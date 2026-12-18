/**
 * GET /api/v1/leads/[id]/origem — de onde veio ESTE negócio (bloco "Origem").
 *
 * Só leitura. A regra de negócio (por negócio primeiro, do contato depois, campo
 * vazio some) mora em `lib/leads/bloco-de-origem.ts`; esta rota só junta as
 * peças, todas pela sessão de quem lê e com o filtro de organização explícito:
 *
 *   1. o NEGÓCIO, pela RLS e pela organização da sessão — é ele que prova a org;
 *   2. a MENSAGEM QUE ABRIU o negócio, nesta ordem:
 *      a. a prova do nascimento por anúncio (`meta_capi_lead_birth_v1.message_id`),
 *         que aponta a mensagem exata;
 *      b. senão, a conversa gravada no registro de nascimento (`lead_created`,
 *         `canal.ingest`, `source_id` = conversa) e, nela, a última mensagem de
 *         ENTRADA com anúncio até o instante em que o negócio nasceu (o negócio
 *         nasce logo depois da mensagem, na mesma ingestão), limitada a
 *         `JANELA_DA_ABERTURA_MS` antes — mensagem mais velha que isso é de outra
 *         oportunidade;
 *   3. o CONTATO, para o que cai como "do contato" (anonimizado não mostra nada);
 *   4. os nomes do anúncio na plataforma, só quando faltam (`resolverHierarquiaDoContato`,
 *      com cache de 7 dias). É o único uso do admin client, sempre com a org da sessão.
 *
 * As leituras 2 e 4 são AUXILIARES: falha nelas vira "sem esse dado", nunca um
 * bloco inteiro em erro — mesma postura do `crm-summary` com o anúncio do painel.
 *
 * Os `custom_fields` do negócio e os dois `source_metadata` (que o rastreio lê pela mesma
 * chave, no topo e no último toque aninhado) saem recortados para o papel (campo não público só para administrador), com as
 * chaves restritas da ORGANIZAÇÃO. Contato pessoal é 404; anonimizado é `vazio`. Há teto
 * por usuário, porque a rota pode ir à Graph.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { fail, falhaInterna, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { chavesRestritasDaOrganizacao } from "@/lib/campos/chaves-restritas";
import { leitorVeCamposRestritos, recortarValores } from "@/lib/campos/recorte-por-papel";
import { traduzir } from "@/lib/i18n/dicionario";
import { lerAnuncioDaMensagem } from "@/lib/leads/atribuicao-de-anuncio";
import {
  comHierarquia,
  faltaNomeDoAnuncio,
  montarOrigemDoNegocio,
  type MensagemDeAbertura,
  type OrigemDoNegocio,
} from "@/lib/leads/bloco-de-origem";
import { CHAVE_ANCORA_CTWA, CHAVE_PROVA_NASCIMENTO_META } from "@/lib/leads/prova-meta-lead-submitted";
import { recortarComUltimoToque } from "@/lib/leads/ultimo-toque";
import { logger } from "@/lib/logger";
import { resolverHierarquiaDoContato } from "@/lib/plataformas-de-anuncio/hierarquia-do-contato";
import { ehUuid } from "@/lib/query/cursor-seguro";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Quanto antes do nascimento do negócio a mensagem com anúncio ainda é "a que abriu". */
export const JANELA_DA_ABERTURA_MS = 10 * 60 * 1000;

/** Teto por pessoa: a rota pode ir à Graph (cota escassa) a cada abertura de ficha. */
export const TETO_DE_LEITURA_POR_USUARIO = 60;
export const JANELA_DE_LEITURA_SEG = 60;

interface RouteCtx {
  params: Promise<{ id: string }>;
}

interface LinhaDoNegocio {
  id: string;
  organization_id: string;
  contact_id: string | null;
  created_at: string;
  source_metadata: unknown;
  custom_fields: unknown;
}

type Db = Awaited<ReturnType<typeof createClient>>;

function objeto(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function texto(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/** O anúncio e o clique gravados numa mensagem. */
function daMensagem(metadata: unknown): MensagemDeAbertura | null {
  const m = objeto(metadata);
  const anuncio = lerAnuncioDaMensagem(m.anuncio);
  const ctwa = texto(objeto(m[CHAVE_ANCORA_CTWA]).ctwa_clid);
  return anuncio || ctwa ? { anuncio, ctwa_clid: ctwa } : null;
}

async function mensagemDeAbertura(
  db: Db,
  orgId: string,
  lead: LinhaDoNegocio,
): Promise<MensagemDeAbertura | null> {
  // a. A prova do nascimento aponta a mensagem exata.
  const prova = objeto(objeto(lead.source_metadata)[CHAVE_PROVA_NASCIMENTO_META]);
  const idDaProva = texto(prova.message_id);
  if (idDaProva && ehUuid(idDaProva)) {
    const { data, error } = await db
      .from("messages")
      .select("metadata")
      .eq("id", idDaProva)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (error) {
      logger.warn("[leads.origem] mensagem da prova não lida", { lead_id: lead.id, detail: error.message.slice(0, 120) });
    } else if (data) {
      const lida = daMensagem((data as { metadata: unknown }).metadata);
      if (lida) return { anuncio: lida.anuncio, ctwa_clid: lida.ctwa_clid ?? texto(prova.ctwa_clid) };
    }
  }

  // b. A conversa do registro de nascimento.
  const { data: nascimento, error: erroDoNascimento } = await db
    .from("crm_lead_activities")
    .select("source_id")
    .eq("lead_id", lead.id)
    .eq("organization_id", orgId)
    .eq("type", "lead_created")
    .eq("source_module", "canal.ingest")
    .order("performed_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (erroDoNascimento) {
    logger.warn("[leads.origem] registro de nascimento não lido", {
      lead_id: lead.id,
      detail: erroDoNascimento.message.slice(0, 120),
    });
    return null;
  }
  const conversa = texto((nascimento as { source_id?: unknown } | null)?.source_id);
  if (!conversa) return null;

  const nasceu = new Date(lead.created_at).getTime();
  if (Number.isNaN(nasceu)) return null;
  const { data: msg, error: erroDaMensagem } = await db
    .from("messages")
    .select("metadata")
    .eq("organization_id", orgId)
    .eq("conversation_id", conversa)
    .eq("direction", "inbound")
    .not("metadata->anuncio", "is", null)
    .lte("created_at", new Date(nasceu).toISOString())
    .gte("created_at", new Date(nasceu - JANELA_DA_ABERTURA_MS).toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (erroDaMensagem) {
    logger.warn("[leads.origem] mensagem de abertura não lida", {
      lead_id: lead.id,
      detail: erroDaMensagem.message.slice(0, 120),
    });
    return null;
  }
  return msg ? daMensagem((msg as { metadata: unknown }).metadata) : null;
}

export async function GET(_req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const { id: leadId } = await ctx.params;

  if (!ehUuid(leadId)) {
    return fail("not_found", traduzir("Negócio não encontrado.", "pt-BR"), 404, { requestId });
  }

  const supabase = await createClient();
  // Mesmo gate da linha do tempo vizinha: quem lê o negócio lê a origem dele.
  const authz = await requireRole("viewer", { requestId, resource: "leads" });
  if (!authz.ok) return authz.response;
  const orgDaSessao = authz.org.orgId;
  const t = (s: string) => traduzir(s, authz.user?.idioma ?? "pt-BR");

  const balde = await checkRateLimit(
    `leads-origem:user:${authz.user?.id ?? orgDaSessao}`,
    TETO_DE_LEITURA_POR_USUARIO,
    JANELA_DE_LEITURA_SEG,
  );
  if (!balde.allowed) {
    return fail("rate_limited", t("Muitas consultas seguidas. Aguarde um minuto."), 429, {
      requestId,
      headers: { "Retry-After": String(JANELA_DE_LEITURA_SEG) },
    });
  }

  // 1 — O NEGÓCIO, pela RLS do caller e com a org da sessão.
  const { data: linha, error: erroDoNegocio } = await supabase
    .from("crm_leads")
    .select("id, organization_id, contact_id, created_at, source_metadata, custom_fields")
    .eq("id", leadId)
    .eq("organization_id", orgDaSessao)
    .maybeSingle();
  if (erroDoNegocio) return falhaInterna("internal_error", erroDoNegocio, { requestId });
  if (!linha) return fail("not_found", t("Negócio não encontrado."), 404, { requestId });
  const lead = linha as unknown as LinhaDoNegocio;
  const orgId = lead.organization_id;

  // 2 — O contato: pessoal fica fora da operação (404, sem vazar); anonimizado não conta
  // de onde veio, e nada mais é lido (nem mensagem, nem negócio, nem plataforma).
  let metadataDoContato: unknown = null;
  if (lead.contact_id) {
    const { data: contato, error: erroDoContato } = await supabase
      .from("contacts")
      .select("source_metadata, is_anonymized, is_personal")
      .eq("id", lead.contact_id)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (erroDoContato) return falhaInterna("internal_error", erroDoContato, { requestId });
    const c = contato as { source_metadata: unknown; is_anonymized: boolean | null; is_personal?: boolean | null } | null;
    if (c?.is_personal === true) return fail("not_found", t("Negócio não encontrado."), 404, { requestId });
    // Contato anonimizado: a ficha existe para provar o apagamento, não para contar de onde veio.
    if (c?.is_anonymized) return ok({ anuncio: null, rastreio: null, vazio: true } satisfies OrigemDoNegocio, { requestId });
    if (c) metadataDoContato = c.source_metadata;
  }

  // 3 — O recorte por papel: as chaves restritas da ORGANIZAÇÃO (definições + todos os funis)
  // valem para os campos do negócio E para os dois `source_metadata`, que o rastreio lê
  // pela mesma chave.
  let metadataDoNegocio: unknown = lead.source_metadata;
  let camposDoNegocio: unknown = lead.custom_fields;
  if (!leitorVeCamposRestritos(authz.org.role)) {
    const lidas = await chavesRestritasDaOrganizacao(supabase, orgId, requestId);
    if (!lidas.ok) return falhaInterna("internal_error", "chaves restritas ilegíveis", { requestId });
    // `recortarValores` só olha o topo: o último toque (`ultimo_toque`) é um objeto aninhado com
    // as mesmas chaves (`utm_*`...), e sem o segundo recorte a chave restrita vazaria por ele.
    const recortar = (meta: unknown): unknown =>
      recortarComUltimoToque(meta, (v) => recortarValores(v, lidas.chaves, authz.org.role));
    camposDoNegocio = recortarValores(lead.custom_fields, lidas.chaves, authz.org.role);
    metadataDoNegocio = recortar(lead.source_metadata);
    metadataDoContato = recortar(metadataDoContato);
  }

  // 4 — A mensagem que abriu o negócio (auxiliar).
  const mensagem = await mensagemDeAbertura(supabase, orgId, lead);

  let origem: OrigemDoNegocio = montarOrigemDoNegocio({
    mensagem,
    metadataDoNegocio,
    camposDoNegocio,
    metadataDoContato,
  });

  // 5 — Nomes do anúncio na plataforma, só quando faltam (auxiliar).
  if (faltaNomeDoAnuncio(origem)) {
    try {
      const h = await resolverHierarquiaDoContato(createAdminClient(), orgId, origem.anuncio!.ad_id!);
      origem = comHierarquia(origem, h);
    } catch (err) {
      logger.warn("[leads.origem] nomes do anúncio não resolvidos", {
        lead_id: lead.id,
        detail: err instanceof Error ? err.message.slice(0, 120) : "erro",
      });
    }
  }

  return ok(origem, { requestId });
}
