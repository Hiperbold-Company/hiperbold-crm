/**
 * POST /api/v1/contacts/[id]/enriquecimento — "Buscar dados da empresa".
 *
 * Por demanda, nunca automático. Atendente (`agent`) ou acima busca; gerente
 * pode forçar o "Atualizar" antes dos 7 dias (`{ "atualizar": true }`). Limites:
 * 200 buscas por dia por organização (Upstash) e 1 a cada 7 dias por contato
 * (pela última coleta ou tentativa paga, no banco). O contato é autorizado pela RLS do
 * client de sessão; o resto usa o admin client SEMPRE filtrado pela organização
 * da sessão.
 *
 * Erros do contrato com a tela: 429 `enrichment_limite_org`, 429
 * `enrichment_limite_contato` (com `proxima_busca_em` em `details`), 422
 * `enrichment_sem_dados` (com `motivo` em `details`), 409 `enrichment_em_andamento`,
 * 502 `enrichment_falhou`.
 *
 * A vaga do dia só volta quando NADA pago rodou (nem provedor nem modelo). A
 * tentativa que gastou e não rendeu dado conta no dia, arma os 7 dias do
 * contato (linha `fonte = 'nenhum'` ou só `tentativa_em`) e é auditada.
 * A gravação é condicional ao contato (`fn_contact_enrichment_gravar`, sob a
 * trava da cascata de LGPD): anonimizado no meio da busca, nada se grava.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { checkRateLimit, devolverRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { llmEdgeConfigFromEnv } from "@/lib/agent-engine/edge/llm/credentials";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { roleAtLeast } from "@/lib/auth/types";
import { buscadorDaProspeccao } from "@/lib/enriquecimento/busca";
import { bucketDaOrganizacao, estadoDoContato, localDaBusca } from "@/lib/enriquecimento/estado";
import { lerSiteDaEmpresa } from "@/lib/enriquecimento/leitura-do-site";
import {
  FONTE_SEM_RESULTADO,
  JANELA_DIARIA_SEGUNDOS,
  LIMITE_DIARIO_POR_ORGANIZACAO,
  LIMITE_POR_ORGANIZACAO_POR_HORA,
  LIMITE_POR_PESSOA_POR_HORA,
  statusDoEnriquecimento,
} from "@/lib/enriquecimento/regras";
import { resumidorPeloModelo } from "@/lib/enriquecimento/resumo";
import { enriquecerContato, gastoVazio, type GastoDaBusca } from "@/lib/enriquecimento/servico";
import { pegarTrava, soltarTrava } from "@/lib/enriquecimento/trava";
import { env } from "@/lib/env";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Context = { params: Promise<{ id: string }> };

/** Orçamento de tempo da busca inteira (site, pesquisa e resumo somados). */
const PRAZO_TOTAL_MS = 50_000;
/** Trava da busca em andamento do mesmo contato (contra clique duplo); vence sozinha se o processo cair. */
const TRAVA_DO_CONTATO_SEGUNDOS = 120;

const corpoSchema = z.object({ atualizar: z.boolean().optional() }).strict();

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Grava pela função condicional. `null` = recusada (contato sumiu, foi anonimizado ou virou
 * grupo); lança só em erro do banco.
 */
async function gravar(
  admin: Admin,
  org: string,
  contactId: string,
  registro: { fonte: string; dados: unknown; custo_tokens: number; provedor: string | null },
): Promise<string | null> {
  const { data, error } = await admin.rpc("fn_contact_enrichment_gravar", {
    p_organization_id: org,
    p_contact_id: contactId,
    p_fonte: registro.fonte,
    p_dados: registro.dados as never,
    p_custo_tokens: registro.custo_tokens,
    p_provedor: registro.provedor,
  });
  if (error) throw new Error(`gravar contact_enrichments: ${error.message}`);
  return typeof data === "string" && data ? new Date(data).toISOString() : null;
}

function gastou(g: GastoDaBusca): boolean {
  return g.provedor || g.modelo;
}

export async function POST(req: NextRequest, ctx: Context): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await ctx.params;

  const authz = await requireRole("agent", { requestId, resource: "contacts" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const org = authz.org.orgId;

  if (!z.uuid().safeParse(id).success) {
    return fail("validation_failed", t("Contato inválido."), 422, { requestId });
  }
  const texto = await req.text().catch(() => "");
  let bruto: unknown = {};
  if (texto.trim()) {
    try {
      bruto = JSON.parse(texto);
    } catch {
      return fail("validation_failed", t("Corpo inválido."), 422, { requestId });
    }
  }
  const corpo = corpoSchema.safeParse(bruto);
  if (!corpo.success) {
    return fail("validation_failed", t("Corpo inválido."), 422, { requestId, details: corpo.error.issues });
  }
  const forcar = corpo.data.atualizar === true && roleAtLeast(authz.org.role, "manager");

  // A RLS decide se ESTA pessoa enxerga o contato (visibilidade por atendente inclusive).
  const supabase = await createClient();
  const { data: contato, error: erroDoContato } = await supabase
    .from("contacts")
    .select("id, email, custom_fields, is_anonymized, kind")
    .eq("id", id)
    .eq("organization_id", org)
    .maybeSingle();
  if (erroDoContato) return fail("internal_error", t("Não foi possível buscar os dados da empresa."), 500, { requestId });
  if (!contato) return fail("not_found", t("Contato não encontrado."), 404, { requestId });
  if (contato.is_anonymized || contato.kind === "whatsapp_group") {
    return fail("enrichment_sem_dados", t("Este contato não pode ter dados de empresa buscados."), 422, {
      requestId,
      details: { motivo: contato.is_anonymized ? "contato_anonimizado" : "grupo" },
    });
  }

  // Trava de verdade (SET NX EX com dono) ANTES de ler os 7 dias: dois cliques juntos não leem
  // os dois "pode buscar" e gastam duas vezes.
  const trava = await pegarTrava(`enriquecimento-contato:${org}:${id}`, TRAVA_DO_CONTATO_SEGUNDOS);
  if (!trava) {
    return fail("enrichment_em_andamento", t("Já há uma busca em andamento para este contato."), 409, { requestId });
  }

  try {
    const admin = createAdminClient();
    const agora = new Date();
    const estado = await estadoDoContato(admin, supabase, org, contato, authz.org.role, agora);

    if (estado.status.proxima_busca_em && !forcar) {
      return fail("enrichment_limite_contato", t("Este contato já foi buscado nos últimos 7 dias."), 429, {
        requestId,
        details: { proxima_busca_em: estado.status.proxima_busca_em },
      });
    }
    if (estado.caminhos.motivo) {
      return fail("enrichment_sem_dados", t("Não há como buscar: falta e-mail de empresa ou o campo Empresa."), 422, {
        requestId,
        details: { motivo: estado.caminhos.motivo },
      });
    }

    // Teto POR PESSOA, que conta toda busca (a sem gasto inclusive, que devolve a vaga da
    // organização): sem ele, um atendente podia fazer o servidor bater sem fim num host público.
    const vagaDaPessoa = await checkRateLimit(
      `enriquecimento-usuario:${org}:${authz.user.id}`,
      LIMITE_POR_PESSOA_POR_HORA,
      3_600,
    );
    // E por organização na mesma hora, também sem devolução: 30 por pessoa vezes a equipe não
    // pode virar tráfego sem teto.
    const vagaHoraria = vagaDaPessoa.allowed
      ? await checkRateLimit(`enriquecimento-org-hora:${org}`, LIMITE_POR_ORGANIZACAO_POR_HORA, 3_600)
      : vagaDaPessoa;
    if (!vagaHoraria.allowed) {
      const fimDaHora = ((vagaHoraria.window_start ?? 0) + 1) * 3_600 * 1000;
      const restamNaHora = Math.max(1, Math.ceil((fimDaHora - Date.now()) / 1000));
      // `details.retry_after_segundos` deixa a tela dizer "em N minutos" sem ler cabeçalho.
      const resposta = fail("enrichment_limite_hora", t("Muitas buscas na última hora. Tente de novo mais tarde."), 429, {
        requestId,
        details: { retry_after_segundos: restamNaHora },
      });
      resposta.headers.set("Retry-After", String(restamNaHora));
      resposta.headers.set("X-RateLimit-Limit", String(vagaHoraria.limit));
      resposta.headers.set("X-RateLimit-Remaining", "0");
      return resposta;
    }

    const vaga = await checkRateLimit(bucketDaOrganizacao(org), LIMITE_DIARIO_POR_ORGANIZACAO, JANELA_DIARIA_SEGUNDOS);
    if (!vaga.allowed) {
      const fimDaJanela = ((vaga.window_start ?? 0) + 1) * JANELA_DIARIA_SEGUNDOS * 1000;
      const restam = Math.max(1, Math.ceil((fimDaJanela - Date.now()) / 1000));
      const resposta = fail("enrichment_limite_org", t("A empresa atingiu o limite de buscas de hoje."), 429, {
        requestId,
      });
      resposta.headers.set("Retry-After", String(restam));
      resposta.headers.set("X-RateLimit-Limit", String(vaga.limit));
      resposta.headers.set("X-RateLimit-Remaining", "0");
      return resposta;
    }

    const gasto = gastoVazio();
    /**
     * A busca não gravou dado. Sem gasto, a vaga volta. Com gasto, a vaga fica, a tentativa é
     * registrada (arma os 7 dias; best-effort: falha aqui não muda a resposta) e auditada.
     * Devolve `false` quando a gravação da tentativa foi RECUSADA (contato anonimizado no meio).
     */
    const encerrarSemDado = async (motivo: string, custoTokens: number, provedor: string | null): Promise<boolean> => {
      let aceita = true;
      if (!gastou(gasto)) {
        await devolverRateLimit(bucketDaOrganizacao(org), JANELA_DIARIA_SEGUNDOS, vaga.window_start);
      } else {
        try {
          aceita =
            (await gravar(admin, org, id, {
              fonte: FONTE_SEM_RESULTADO,
              dados: {},
              custo_tokens: custoTokens,
              provedor,
            })) !== null;
        } catch (err) {
          logger.warn("[enriquecimento] não registrei a tentativa sem resultado", {
            organization_id: org,
            request_id: requestId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      await audit({
        action: "contact.enrichment_failed",
        actorUserId: authz.user.id,
        organizationId: org,
        resourceType: "contact",
        resourceId: id,
        requestId,
        metadata: {
          contact_id: id,
          motivo,
          provedor_chamado: gasto.provedor,
          modelo_chamado: gasto.modelo,
          custo_tokens: custoTokens,
          vaga_devolvida: !gastou(gasto),
        },
      });
      return aceita;
    };

    const prazo = Date.now() + PRAZO_TOTAL_MS;
    const pool = getRequestPool();
    let resultado: Awaited<ReturnType<typeof enriquecerContato>>;
    try {
      resultado = await enriquecerContato(
        { dominio: estado.dominio, empresa: estado.empresa, local: localDaBusca(estado.pais) },
        {
          lerSite: (endereco, ate, sinal) => lerSiteDaEmpresa(endereco, { prazo: ate, sinal }),
          buscador: await buscadorDaProspeccao(pool, admin, org, estado.settings),
          resumir: resumidorPeloModelo(pool, llmEdgeConfigFromEnv(env), org, id),
          prazo,
          gasto,
        },
      );
    } catch (err) {
      logger.warn("[enriquecimento] busca falhou", {
        organization_id: org,
        request_id: requestId,
        error: err instanceof Error ? err.message : String(err),
      });
      await encerrarSemDado("falha_na_busca", 0, null);
      return fail("enrichment_falhou", t("Não foi possível buscar os dados da empresa agora."), 502, { requestId });
    }

    if (!resultado.ok) {
      await encerrarSemDado(resultado.motivo, 0, null);
      return fail("enrichment_sem_dados", t("Não encontramos dados públicos desta empresa."), 422, {
        requestId,
        details: { motivo: resultado.motivo },
      });
    }

    let coletadoEm: string | null;
    try {
      coletadoEm = await gravar(admin, org, id, {
        fonte: resultado.fonte,
        dados: resultado.dados,
        custo_tokens: resultado.custo_tokens,
        provedor: resultado.provedor,
      });
    } catch (err) {
      logger.warn("[enriquecimento] não gravei o resultado", {
        organization_id: org,
        request_id: requestId,
        error: err instanceof Error ? err.message : String(err),
      });
      await encerrarSemDado("erro_ao_gravar", resultado.custo_tokens, resultado.provedor);
      return fail("internal_error", t("Não foi possível buscar os dados da empresa agora."), 500, { requestId });
    }
    if (coletadoEm === null) {
      // O contato foi anonimizado (ou removido) durante a busca: nada foi gravado. A tentativa
      // também é recusada pela mesma guarda, então nenhuma linha renasce para o titular.
      await encerrarSemDado("contato_anonimizado", resultado.custo_tokens, resultado.provedor);
      return fail("enrichment_sem_dados", t("Este contato não pode ter dados de empresa buscados."), 422, {
        requestId,
        details: { motivo: "contato_anonimizado" },
      });
    }

    // Sem dado do contato no metadata: só como a busca foi feita e quanto custou.
    await audit({
      action: "contact.enrichment_collected",
      actorUserId: authz.user.id,
      organizationId: org,
      resourceType: "contact",
      resourceId: id,
      requestId,
      metadata: {
        contact_id: id,
        fonte: resultado.fonte,
        provedor: resultado.provedor,
        custo_tokens: resultado.custo_tokens,
        atualizacao: estado.registro !== null || estado.registroInvalido,
        forcada: forcar && estado.status.proxima_busca_em !== null,
      },
    });

    const status = statusDoEnriquecimento({
      caminhos: estado.caminhos,
      temChaveDoProvedor: estado.temChave,
      coletadoEm,
      parcial: resultado.dados.parcial,
      limiteOrgAtingido: vaga.count >= LIMITE_DIARIO_POR_ORGANIZACAO,
      gerenteOuAcima: roleAtLeast(authz.org.role, "manager"),
      agora: new Date(),
    });
    return ok(
      {
        enrichment: { ...resultado.dados, fonte: resultado.fonte, coletado_em: coletadoEm, collected_at: coletadoEm },
        enriquecimento_status: status,
      },
      { requestId },
    );
  } finally {
    await soltarTrava(trava);
  }
}
