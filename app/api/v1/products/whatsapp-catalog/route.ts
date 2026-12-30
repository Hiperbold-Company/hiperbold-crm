/**
 * POST /api/v1/products/whatsapp-catalog — conferir (`dry_run`, o padrão) ou sincronizar o catálogo
 * do WhatsApp de um número conectado. DELETE — desligar a sincronização.
 *
 * A loja cadastra no WhatsApp Business; o CRM só LÊ. A regra está em `lib/catalogo/whatsapp-rodada.ts`,
 * a mesma do cron `catalog-whatsapp-sync`. Aqui moram as guardas:
 *
 *  - Módulo opcional `catalogo_do_whatsapp` (migration 1320): sem ele, ou com a empresa parada, 404.
 *  - `manager` ou acima: a rodada muda o preço que o atendente de IA responde.
 *  - A organização vem do COOKIE, nunca do corpo; a conexão é procurada DENTRO dela, e a de outra
 *    empresa responde o mesmo "não existe mais" de uma conexão inexistente.
 *  - Quem escreve segura a trava da empresa, a mesma do cron: com outra rodada andando, 409.
 *
 * Desligar NÃO apaga a fonte: ela guarda de qual número vieram os produtos, e é por isso que ligar
 * outro número depois desativa os do anterior. Nenhum produto muda ao desligar.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { recusarEscritaEmModoLeitura } from "@/lib/billing/assinatura/recusa-de-escrita";
import { resumoDoPlano } from "@/lib/catalogo/feed";
import { catalogoDoWhatsAppInstalado, catalogoDoWhatsAppLigado } from "@/lib/catalogo/modulo-do-whatsapp";
import { chaveDaTravaDoWhatsApp, comTravaDaRodada } from "@/lib/catalogo/trava-da-rodada";
import {
  aplicarRodada,
  errosPeloNome,
  lerFonteDoWhatsApp,
  prepararRodada,
  resolverAvisoDoWhatsApp,
} from "@/lib/catalogo/whatsapp-rodada";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Acima das voltas de um "Sincronizar agora" da tela (`MAXIMO_DE_VOLTAS`), com folga para repetir. */
const MAXIMO_POR_HORA = 40;
const JANELA_SEGUNDOS = 3600;
const MAXIMO_DE_FOTOS_POR_RODADA = 50;
/** A leitura e as fotos juntas, abaixo do corte de 100 s do proxy. */
const PRAZO_DA_RODADA_MS = 75_000;
const ERROS_NA_RESPOSTA = 20;

/**
 * Rodadas da tela ao mesmo tempo neste processo, somando todas as empresas: cada uma segura até 16 MB
 * de catálogo, as fotos em andamento e uma conexão do pool.
 */
const MAXIMO_SIMULTANEAS = 3;
let emCurso = 0;

const corpoSchema = z.object({
  channel_session_id: z.string().uuid(),
  dry_run: z.boolean().default(true),
  /** O `numero` que o "Conferir" devolveu: sem ele, trocar o número sincronizado é recusado. */
  numero_conferido: z.string().max(40).optional(),
  /** Da segunda volta em diante do mesmo "Sincronizar agora": o resumo gravado soma as voltas. */
  continuacao: z.boolean().default(false),
});

type Acesso =
  | { ok: false; resposta: Response }
  | {
      ok: true;
      admin: ReturnType<typeof createAdminClient>;
      orgId: string;
      userId: string;
      idioma: Idioma;
      t: (texto: string) => string;
    };

/** As guardas do POST e do DELETE, na ordem: instalação, papel, empresa. */
async function autorizar(requestId: string): Promise<Acesso> {
  const admin = createAdminClient();
  const ausente = () => ({ ok: false as const, resposta: fail("not_found", "Not found", 404, { requestId }) });
  if (!(await catalogoDoWhatsAppInstalado(admin))) return ausente();
  const authz = await requireRole("manager", { requestId, resource: "catalog_products" });
  if (!authz.ok) return { ok: false, resposta: authz.response };
  if (!(await catalogoDoWhatsAppLigado(admin, authz.org.orgId))) return ausente();
  return {
    ok: true,
    admin,
    orgId: authz.org.orgId,
    userId: authz.user.id,
    idioma: authz.user.idioma,
    t: (texto) => traduzir(texto, authz.user.idioma),
  };
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const acesso = await autorizar(requestId);
  if (!acesso.ok) return acesso.resposta;
  // Antes do limite por hora: quem não entrou não gasta a cota.
  if (emCurso >= MAXIMO_SIMULTANEAS) {
    return fail(
      "rate_limited",
      acesso.t("Há muitas leituras de catálogo ao mesmo tempo. Tente de novo em instantes."),
      429,
      { requestId, headers: { "Retry-After": "15" } },
    );
  }
  emCurso += 1;
  try {
    return await conferirOuSincronizar(req, requestId, acesso);
  } finally {
    emCurso -= 1;
  }
}

async function conferirOuSincronizar(
  req: NextRequest,
  requestId: string,
  acesso: Extract<Acesso, { ok: true }>,
): Promise<Response> {
  const { admin, orgId, t } = acesso;

  const balde = await checkRateLimit(`catalog-whatsapp:${orgId}`, MAXIMO_POR_HORA, JANELA_SEGUNDOS);
  if (!balde.allowed) {
    return fail("rate_limited", t("Limite de leituras do catálogo nesta hora atingido. Tente de novo mais tarde."), 429, {
      requestId,
      headers: {
        "Retry-After": String(JANELA_SEGUNDOS),
        "X-RateLimit-Limit": String(balde.limit),
        "X-RateLimit-Remaining": String(Math.max(0, balde.limit - balde.count)),
      },
    });
  }

  const parsed = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Dados inválidos."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }
  const { channel_session_id: conexaoId, dry_run: soConferir } = parsed.data;
  if (!soConferir) {
    const emLeitura = await recusarEscritaEmModoLeitura(orgId, requestId, acesso.idioma);
    if (emLeitura) return emLeitura;
  }
  const contexto = {
    orgId,
    conexaoId,
    soConferir,
    numeroConferido: parsed.data.numero_conferido,
    t,
    requestId,
    prazoFinal: Date.now() + PRAZO_DA_RODADA_MS,
  };
  const recusar = (motivo: string) => fail("validation_failed", motivo, 422, { requestId });

  try {
    if (soConferir) {
      const preparo = await prepararRodada(admin, await lerFonteDoWhatsApp(admin, orgId), contexto);
      if (!preparo.ok) return recusar(preparo.motivo);
      const { plano, troca, nomes, numero } = preparo.rodada;
      return ok(
        {
          aplicado: false,
          numero,
          troca_de_numero: troca && plano.desativar.length > 0,
          resumo: resumoDoPlano(plano),
          recusa: plano.recusa,
          erros: errosPeloNome(plano.errosPorItem.slice(0, ERROS_NA_RESPOSTA), nomes),
        },
        { requestId },
      );
    }

    const rodada = await comTravaDaRodada(
      getRequestPool(),
      async (): Promise<Response> => {
        // A fonte é lida DENTRO da trava: o cron pode ter acabado de mexer nela.
        const preparo = await prepararRodada(admin, await lerFonteDoWhatsApp(admin, orgId), contexto);
        if (!preparo.ok) return recusar(preparo.motivo);
        if (preparo.rodada.plano.recusa) return recusar(preparo.rodada.plano.recusa);
        const { resumo, erros } = await aplicarRodada(admin, preparo.rodada, {
          ...contexto,
          maximoDeFotos: MAXIMO_DE_FOTOS_POR_RODADA,
          continuacao: parsed.data.continuacao,
        });
        await audit({
          organizationId: orgId,
          actorUserId: acesso.userId,
          action: "catalog_products.synced_from_whatsapp",
          resourceType: "catalog_products",
          requestId,
          metadata: { origem: "tela", channel_session_id: conexaoId, troca: preparo.rodada.troca, ...resumo },
        });
        return ok({ aplicado: true, resumo, erros: erros.slice(0, ERROS_NA_RESPOSTA) }, { requestId });
      },
      chaveDaTravaDoWhatsApp(orgId),
    );
    return rodada.ocupado ? emAndamento(t, requestId) : rodada.valor;
  } catch (erro) {
    logger.error("[catalogo-do-whatsapp] rodada pela tela falhou", {
      organization_id: orgId,
      requestId,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t("Não foi possível sincronizar o catálogo."), 500, { requestId });
  }
}

function emAndamento(t: (texto: string) => string, requestId: string): Response {
  return fail("state_conflict", t("O catálogo já está sincronizando. Espere um minuto e tente de novo."), 409, { requestId });
}

/** Sem parâmetro: a fonte é UMA por empresa, e a empresa vem do cookie. */
export async function DELETE(): Promise<Response> {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const acesso = await autorizar(requestId);
  if (!acesso.ok) return acesso.resposta;
  const { admin, orgId, t } = acesso;

  try {
    const rodada = await comTravaDaRodada(
      getRequestPool(),
      async (): Promise<Response> => {
        const fonte = await lerFonteDoWhatsApp(admin, orgId);
        if (!fonte?.ativo) return fail("not_found", t("O catálogo do WhatsApp já está desligado."), 404, { requestId });
        const { error } = await admin
          .from("catalog_whatsapp_sources")
          .update({ ativo: false, falhas_seguidas: 0, ultimo_erro: null })
          .eq("organization_id", orgId);
        if (error) throw new Error(error.message);
        await resolverAvisoDoWhatsApp(admin, orgId);
        await audit({
          organizationId: orgId,
          actorUserId: acesso.userId,
          action: "catalog_whatsapp_source.disabled",
          resourceType: "catalog_whatsapp_sources",
          resourceId: fonte.id,
          requestId,
          metadata: { channel_session_id: fonte.channel_session_id },
        });
        return ok({ desligado: true }, { requestId });
      },
      chaveDaTravaDoWhatsApp(orgId),
    );
    return rodada.ocupado ? emAndamento(t, requestId) : rodada.valor;
  } catch (erro) {
    logger.error("[catalogo-do-whatsapp] desligar falhou", {
      organization_id: orgId,
      requestId,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t("Não foi possível desligar o catálogo do WhatsApp."), 500, { requestId });
  }
}
