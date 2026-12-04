/**
 * POST /api/v1/contacts/[id]/enriquecimento — "Buscar dados da empresa".
 *
 * Por demanda, nunca automático. Atendente (`agent`) ou acima busca; gerente
 * pode forçar o "Atualizar" antes dos 7 dias (`{ "atualizar": true }`). Limites:
 * 200 buscas por dia por organização (Upstash) e 1 a cada 7 dias por contato
 * (pela data da última coleta, no banco). O contato é autorizado pela RLS do
 * client de sessão; o resto usa o admin client SEMPRE filtrado pela organização
 * da sessão.
 *
 * Erros do contrato com a tela: 429 `enrichment_limite_org`, 429
 * `enrichment_limite_contato` (com `proxima_busca_em` em `details`), 422
 * `enrichment_sem_dados` (com `motivo` em `details`). A vaga do dia é devolvida
 * quando a busca não rende dado: só conta o que gravou.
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
import { bucketDaOrganizacao, estadoDoContato, localDoContato } from "@/lib/enriquecimento/estado";
import { lerSiteDaEmpresa } from "@/lib/enriquecimento/leitura-do-site";
import {
  JANELA_DIARIA_SEGUNDOS,
  LIMITE_DIARIO_POR_ORGANIZACAO,
  statusDoEnriquecimento,
} from "@/lib/enriquecimento/regras";
import { resumidorPeloModelo } from "@/lib/enriquecimento/resumo";
import { enriquecerContato } from "@/lib/enriquecimento/servico";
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
/** Trava da busca em andamento do mesmo contato (contra clique duplo). */
const TRAVA_DO_CONTATO_SEGUNDOS = 120;

const corpoSchema = z.object({ atualizar: z.boolean().optional() }).strict();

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
    .select("id, email, custom_fields, city, state, is_anonymized, kind")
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

  const admin = createAdminClient();
  const agora = new Date();
  const estado = await estadoDoContato(admin, org, contato, authz.org.role, agora);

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

  const travaBucket = `enriquecimento-contato:${org}:${id}`;
  const trava = await checkRateLimit(travaBucket, 1, TRAVA_DO_CONTATO_SEGUNDOS);
  if (!trava.allowed) {
    return fail("enrichment_em_andamento", t("Já há uma busca em andamento para este contato."), 409, { requestId });
  }

  try {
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

    const prazo = Date.now() + PRAZO_TOTAL_MS;
    const pool = getRequestPool();
    let resultado: Awaited<ReturnType<typeof enriquecerContato>>;
    try {
      resultado = await enriquecerContato(
        { dominio: estado.dominio, empresa: estado.empresa, local: localDoContato(contato) },
        {
          lerSite: (endereco, ate) => lerSiteDaEmpresa(endereco, { prazo: ate }),
          buscador: await buscadorDaProspeccao(pool, admin, org, estado.settings),
          resumir: resumidorPeloModelo(pool, llmEdgeConfigFromEnv(env), org, id),
          prazo,
        },
      );
    } catch (err) {
      await devolverRateLimit(bucketDaOrganizacao(org), JANELA_DIARIA_SEGUNDOS, vaga.window_start);
      logger.warn("[enriquecimento] busca falhou", {
        organization_id: org,
        request_id: requestId,
        error: err instanceof Error ? err.message : String(err),
      });
      return fail("enrichment_falhou", t("Não foi possível buscar os dados da empresa agora."), 502, { requestId });
    }

    if (!resultado.ok) {
      await devolverRateLimit(bucketDaOrganizacao(org), JANELA_DIARIA_SEGUNDOS, vaga.window_start);
      return fail("enrichment_sem_dados", t("Não encontramos dados públicos desta empresa."), 422, {
        requestId,
        details: { motivo: resultado.motivo },
      });
    }

    const coletadoEm = new Date().toISOString();
    const { error: erroAoGravar } = await admin.from("contact_enrichments").upsert(
      {
        organization_id: org,
        contact_id: id,
        fonte: resultado.fonte,
        dados: resultado.dados,
        coletado_em: coletadoEm,
        custo_tokens: resultado.custo_tokens,
        provedor: resultado.provedor,
        updated_at: coletadoEm,
      },
      { onConflict: "organization_id,contact_id" },
    );
    if (erroAoGravar) {
      await devolverRateLimit(bucketDaOrganizacao(org), JANELA_DIARIA_SEGUNDOS, vaga.window_start);
      return fail("internal_error", t("Não foi possível buscar os dados da empresa agora."), 500, { requestId });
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
    await devolverRateLimit(travaBucket, TRAVA_DO_CONTATO_SEGUNDOS, trava.window_start);
  }
}
