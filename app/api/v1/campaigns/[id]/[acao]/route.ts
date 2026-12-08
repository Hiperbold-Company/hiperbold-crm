/**
 * POST /api/v1/campaigns/:id/:acao — preparar, iniciar, agendar, pausar,
 * retomar, cancelar, duplicar e testar.
 *
 * ═══ Por que UMA rota e não oito ═══
 *
 * As oito fazem a mesma coisa em volta: conferir papel, carregar a campanha da
 * organização certa, pedir a transição à máquina de estados, auditar. Espalhado
 * em oito arquivos, esse "em volta" diverge — e o dia em que um deles esquecer de
 * conferir o estado é o dia em que uma campanha cancelada volta a enviar. As
 * ações em si moram em `lib/campanhas/acoes.ts`; aqui só há despacho.
 *
 * O caminho na URL continua sendo o da Spec 12 §16 (`/prepare`, `/start`, …, em
 * português): `acao` é validada contra um mapa fechado, então nenhuma URL
 * inventada chega ao banco.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { checkRateLimit, devolverRateLimit, type RateLimitResult } from "@/lib/ai/dispatcher/rate-limit";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import { requireRole } from "@/lib/auth/require-role";
import {
  agendarAcao,
  cancelarAcao,
  carregarCampanha,
  duplicarAcao,
  iniciarAcao,
  pausarAcao,
  prepararAcao,
  testarAcao,
  testarParaMimAcao,
  type Desfecho,
} from "@/lib/campanhas/acoes";
import { criarPortasDoTesteParaMim, nomeDeQuemTesta } from "@/lib/campanhas/teste-para-mim";
import { agendarSchema, testarSchema } from "@/lib/campanhas/schemas";
import { knobsDoCanal } from "@/lib/automation/janela-do-canal";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const ACOES = [
  "preparar",
  "iniciar",
  "agendar",
  "pausar",
  "retomar",
  "cancelar",
  "duplicar",
  "testar",
] as const;

type Acao = (typeof ACOES)[number];

/** "Enviar um teste para mim": no máximo cinco por usuário, por campanha, a cada dez minutos. */
const TESTES_PARA_MIM = 5;
const JANELA_DO_TESTE_PARA_MIM_S = 600;
/**
 * O segundo balde, só por organização e usuário (sem a campanha): vinte por
 * hora. Sem ele, quem tem dez campanhas manda cinquenta testes em dez minutos
 * pelo mesmo número.
 */
const TESTES_PARA_MIM_POR_HORA = 20;
const JANELA_DO_TESTE_PARA_MIM_POR_HORA_S = 3600;

/** Segundos até a janela do balde virar — o `Retry-After` do 429. */
function esperaDoBalde(balde: RateLimitResult): number {
  const janela = balde.window_start ?? Math.floor(Date.now() / (balde.window_sec * 1000));
  const fimDaJanela = (janela + 1) * balde.window_sec * 1000;
  return Math.max(1, Math.ceil((fimDaJanela - Date.now()) / 1000));
}

function ehAcao(valor: string): valor is Acao {
  return (ACOES as readonly string[]).includes(valor);
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string; acao: string }> },
): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "campaigns" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { id, acao } = await ctx.params;

  if (!ehAcao(acao)) {
    return fail("not_found", t("Ação de campanha desconhecida."), 404, { requestId });
  }

  // Admin client porque duas ações ENVIAM (teste e, por tabela, a preparação
  // lê contatos de toda a organização). Toda consulta filtra `organization_id`
  // à mão, resolvido do papel conferido acima — nunca do corpo.
  const admin = createAdminClient();
  const carregada = await carregarCampanha(admin, authz.org.orgId, id);
  if (!carregada.ok) {
    return fail(carregada.codigo, t(carregada.mensagem), carregada.status, { requestId });
  }
  const campanha = carregada.campanha;
  const agora = new Date();

  let desfecho: Desfecho<Record<string, unknown>>;
  let acaoAuditada: AuditAction | null = null;
  let extra: Record<string, unknown> = {};
  /** As vagas do limite que este pedido tomou, para devolver se nada sair. */
  let vagasTomadas: Array<{ bucket: string; janela: number; inicio?: number }> = [];

  switch (acao) {
    case "preparar": {
      desfecho = await prepararAcao(admin, campanha, agora);
      acaoAuditada = "campaign.prepared";
      break;
    }
    case "iniciar":
    case "retomar": {
      const r = await iniciarAcao(admin, campanha, agora);
      desfecho = r;
      acaoAuditada = r.ok && r.retomada ? "campaign.resumed" : "campaign.started";
      break;
    }
    case "agendar": {
      const parsed = agendarSchema.safeParse(await req.json().catch(() => null));
      if (!parsed.success) {
        return fail("validation_failed", t("Informe a data do agendamento."), 422, { requestId });
      }
      const r = await agendarAcao(admin, campanha, new Date(parsed.data.scheduled_at), agora);
      desfecho = r;
      // A repetição idempotente (mesmo instante) não escreveu nada: não audita de novo.
      acaoAuditada = r.ok && r.repetida ? null : "campaign.scheduled";
      extra = { scheduled_at: parsed.data.scheduled_at };
      break;
    }
    case "pausar": {
      desfecho = await pausarAcao(admin, campanha, agora);
      acaoAuditada = "campaign.paused";
      break;
    }
    case "cancelar": {
      desfecho = await cancelarAcao(admin, campanha, agora);
      acaoAuditada = "campaign.cancelled";
      break;
    }
    case "duplicar": {
      desfecho = await duplicarAcao(admin, campanha, authz.user.id);
      acaoAuditada = "campaign.duplicated";
      break;
    }
    case "testar": {
      const parsed = testarSchema.safeParse(await req.json().catch(() => null));
      if (!parsed.success) {
        return fail("validation_failed", t("Escolha um contato para o teste."), 422, { requestId });
      }
      if ("para_mim" in parsed.data) {
        // Dois baldes: por usuário E campanha (cinco em dez minutos já são
        // conferência de sobra) e por usuário na organização (vinte por hora,
        // somando todas as campanhas). O teste gasta o teto do número.
        const porCampanha = `campanha-teste-para-mim:${authz.org.orgId}:${campanha.id}:${authz.user.id}`;
        const balde = await checkRateLimit(porCampanha, TESTES_PARA_MIM, JANELA_DO_TESTE_PARA_MIM_S);
        if (!balde.allowed) {
          return fail(
            "rate_limited",
            t("Você já mandou cinco testes para você nos últimos minutos. Espere um pouco antes do próximo."),
            429,
            {
              requestId,
              headers: {
                "Retry-After": String(esperaDoBalde(balde)),
                "X-RateLimit-Limit": String(balde.limit),
                "X-RateLimit-Remaining": String(Math.max(0, balde.limit - balde.count)),
              },
            },
          );
        }
        const porUsuario = `campanha-teste-para-mim-hora:${authz.org.orgId}:${authz.user.id}`;
        const baldeDaHora = await checkRateLimit(
          porUsuario,
          TESTES_PARA_MIM_POR_HORA,
          JANELA_DO_TESTE_PARA_MIM_POR_HORA_S,
        );
        if (!baldeDaHora.allowed) {
          // O primeiro balde cedeu uma vaga a um pedido que não vai sair: devolve.
          await devolverRateLimit(porCampanha, JANELA_DO_TESTE_PARA_MIM_S, balde.window_start);
          return fail(
            "rate_limited",
            t("Você já mandou 20 testes para você na última hora. Espere um pouco antes do próximo."),
            429,
            {
              requestId,
              headers: {
                "Retry-After": String(esperaDoBalde(baldeDaHora)),
                "X-RateLimit-Limit": String(baldeDaHora.limit),
                "X-RateLimit-Remaining": String(Math.max(0, baldeDaHora.limit - baldeDaHora.count)),
              },
            },
          );
        }
        vagasTomadas = [
          { bucket: porCampanha, janela: JANELA_DO_TESTE_PARA_MIM_S, inicio: balde.window_start },
          { bucket: porUsuario, janela: JANELA_DO_TESTE_PARA_MIM_POR_HORA_S, inicio: baldeDaHora.window_start },
        ];
        const knobs = await knobsDoCanal(admin, authz.org.orgId, campanha.channel_session_id);
        // Usuário e organização da SESSÃO (`authz`), nunca do corpo.
        desfecho = await testarParaMimAcao(
          admin,
          campanha,
          { id: authz.user.id, nome: nomeDeQuemTesta(authz.user) },
          agora,
          knobs.timezone,
          await criarPortasDoTesteParaMim(admin),
        );
        acaoAuditada = "campaign.test_sent";
        extra = { para_mim: true };
        break;
      }
      // O fuso é o do NÚMERO (channel_knobs), que é o mesmo que a janela de
      // envio usa — a saudação do teste tem de ser a que o destinatário veria.
      const knobs = await knobsDoCanal(admin, authz.org.orgId, campanha.channel_session_id);
      desfecho = await testarAcao(admin, campanha, parsed.data.contact_id, agora, knobs.timezone);
      acaoAuditada = "campaign.test_sent";
      break;
    }
  }

  if (!desfecho.ok) {
    if (desfecho.baloesEnviados === undefined) {
      // Recusa ANTES de qualquer envio (perfil sem WhatsApp, número
      // desconectado, ritmo, conteúdo): nada saiu, a vaga volta.
      for (const v of vagasTomadas) await devolverRateLimit(v.bucket, v.janela, v.inicio);
    } else if (desfecho.baloesEnviados > 0 && acaoAuditada) {
      // Envio PARCIAL: algum balão chegou ao aparelho, então houve mensagem
      // saindo em nome da organização — auditada, com quantos saíram.
      void audit({
        action: acaoAuditada,
        actorUserId: authz.user.id,
        organizationId: authz.org.orgId,
        resourceType: "campaign",
        resourceId: campanha.id,
        requestId,
        metadata: { ...extra, parcial: true, baloes_enviados: desfecho.baloesEnviados },
      });
    }
    return fail(desfecho.codigo, t(desfecho.mensagem), desfecho.status, { requestId });
  }

  if (acaoAuditada) {
    void audit({
      action: acaoAuditada,
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "campaign",
      resourceId: campanha.id,
      requestId,
      // Sem telefone (nem mascarado: `destino_mascarado` fica só na resposta —
      // o `actorUserId` já diz de quem era o WhatsApp) e sem texto: id e
      // contagem bastam para responder "quem mandou isso, e quando?".
      metadata: { ...extra, ...semDestino(semOk(desfecho)) },
    });
  }

  return ok(semOk(desfecho), { requestId });
}

/** O metadata do audit sem o número de destino, nem mascarado. */
function semDestino(d: Record<string, unknown>): Record<string, unknown> {
  const { destino_mascarado: _destino, ...resto } = d;
  return resto;
}

/** O corpo da resposta sem o `ok`, que é ruído para quem lê `{ data }`. */
function semOk(d: { ok: true } & Record<string, unknown>): Record<string, unknown> {
  const { ok: _ignorado, ...resto } = d;
  return resto;
}
