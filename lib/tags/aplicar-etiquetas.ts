/**
 * A escrita de etiquetas num alvo (conversa, contato ou negócio) — UMA porta para
 * `crm_manage_tags` e para a aprovação de uma sugestão da IA (migration 1046).
 *
 * Antes desta extração o corpo vivia dentro da ferramenta MCP. A aprovação em
 * IA › Sugestões precisa exatamente das mesmas regras (normalização, teto de 20,
 * audit, evento "ganhou tag"), e uma cópia ficaria para trás na primeira mudança.
 *
 * Tenancy: o cliente é o ADMIN (service role) — todo acesso filtra
 * `organization_id`, que vem de fonte confiável (contexto MCP ou sessão).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { observeServiceOrigin } from "@/lib/atendimento/origem";
import { audit } from "@/lib/audit";
import { normalizarTags } from "@/lib/contacts/tag-normalizada";
import { emitLeadActivity, type ActivityEvidence } from "@/lib/leads/activity-emitter";
import { logger } from "@/lib/logger";
import { env } from "@/lib/env";
import { conversationTagsSchema } from "@/lib/schemas/messaging";
import { chavesDoVocabularioEmSettings, etiquetasQueAIaAplica, regraDaIaAtiva } from "@/lib/tags/ia-aplica";

export type AlvoDeEtiqueta = "conversation" | "contact" | "lead";

const TABELA: Record<AlvoDeEtiqueta, "conversations" | "contacts" | "crm_leads"> = {
  conversation: "conversations",
  contact: "contacts",
  lead: "crm_leads",
};

const ACAO_DE_AUDIT = {
  conversation: "conversation.tags_changed",
  contact: "contact.tags_changed",
  lead: "lead.tags_changed",
} as const;

/**
 * O evento "ganhou tag" de cada alvo — o MESMO que a tela emite. Conversa não
 * tem esse gatilho.
 */
const EVENTO_TAG_ADICIONADA = {
  contact: { eventType: "contact.tag_added", entityKind: "contact" },
  lead: { eventType: "lead.tag_added", entityKind: "crm_lead" },
} as const;

export interface AplicarEtiquetasInput {
  supabase: SupabaseClient;
  organizationId: string;
  requestId: string;
  actor: Actor;
  apiTokenId: string | null;
  alvo: AlvoDeEtiqueta;
  alvoId: string;
  /** Já normalizadas (`conversationTagSchema`). */
  adicionar: readonly string[];
  remover: readonly string[];
  /** De onde veio a escrita, para o audit e o evento. */
  via: "mcp" | "sugestao_aprovada";
}

function metadataDoAtor(actor: Actor): { actorUserId: string | null; metadataActor: Record<string, unknown> } {
  if (actor.type === "user") return { actorUserId: actor.id, metadataActor: { actor_type: "user" } };
  return { actorUserId: null, metadataActor: { actor_type: actor.type, actor_id: actor.id } };
}

/**
 * O lastro da autoria da IA na timeline. O runtime nativo põe o id do RUN em
 * `actor.id` (diferente de `agent_id`); só nesse caso há um `ai_agent_runs` para
 * apontar. Sem lastro, `buildLeadActivityRow` grava como sistema mantendo o
 * agente — nunca inventa um run.
 */
function lastroDaIa(actor: Actor): ActivityEvidence | null {
  if (actor.type !== "ai_agent") return null;
  if (!actor.agent_id || actor.id === actor.agent_id) return null;
  return { run_ids: [actor.id] };
}

/** Lança `target_not_found` quando o alvo não é desta organização. */
export async function aplicarEtiquetas(input: AplicarEtiquetasInput): Promise<{ tags: string[]; adicionadas: string[] }> {
  const { supabase, organizationId, alvo, alvoId } = input;
  const removerSet = new Set(input.remover);
  const tabela = TABELA[alvo];

  const colunas: string = alvo === "lead" ? "id, tags, contact_id" : "id, tags";
  const { data, error: fetchErr } = await supabase
    .from(tabela)
    .select(colunas)
    .eq("id", alvoId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (fetchErr) throw new Error(fetchErr.message);
  if (!data) throw new Error("target_not_found");
  const row = data as unknown as { tags: string[] | null; contact_id?: string | null };

  // O gravado pode vir em caixa mista (anterior à #1224): sem normalizar, um
  // `remove: ["vip"]` não alcançaria o "VIP" do banco.
  const atuais = normalizarTags(row.tags ?? []);
  const juntas = [...atuais, ...input.adicionar].filter((t) => !removerSet.has(t));
  // Dedup + teto de 20 (rejeita se estourar) — mesma validação da G3-05.
  const proximas = conversationTagsSchema.parse(juntas);

  // Só as que o alvo NÃO tinha: pôr de novo a que já estava não é "ganhar".
  const adicionadas = proximas.filter((t) => !atuais.includes(t));
  const removidas = atuais.filter((t) => !proximas.includes(t));
  const evento = alvo === "conversation" ? null : EVENTO_TAG_ADICIONADA[alvo];
  const contatoDoAlvo = alvo === "contact" ? alvoId : (row.contact_id ?? null);
  const origemDoAtendimento =
    evento && adicionadas.length > 0 ? await observeServiceOrigin(supabase, organizationId, contatoDoAlvo) : null;

  const { error: updateErr } = await supabase
    .from(tabela)
    .update({ tags: proximas })
    .eq("id", alvoId)
    .eq("organization_id", organizationId);
  if (updateErr) throw new Error(updateErr.message);

  const a = metadataDoAtor(input.actor);
  await audit({
    action: ACAO_DE_AUDIT[alvo],
    actorUserId: a.actorUserId,
    actorApiTokenId: input.apiTokenId,
    organizationId,
    resourceType: alvo,
    resourceId: alvoId,
    requestId: input.requestId,
    metadata: { ...a.metadataActor, tags: proximas, via: input.via },
  });

  // A timeline do negócio diz QUEM mudou as etiquetas: a IA (anel e nome) ou a
  // pessoa que aprovou a sugestão. Pessoa e integração pela MCP seguem como antes
  // (sem atividade). Fire-and-forget: a atividade não desfaz a escrita.
  const contaNaTimeline = input.actor.type === "ai_agent" || input.via === "sugestao_aprovada";
  if (alvo === "lead" && contaNaTimeline && (adicionadas.length > 0 || removidas.length > 0)) {
    const atividade = await emitLeadActivity(supabase, {
      organizationId,
      leadId: alvoId,
      contactId: row.contact_id ?? null,
      type: "lead_edited",
      sourceModule: input.via === "mcp" ? "mcp" : "ai_tag_suggestions",
      sourceId: alvoId,
      actor: input.actor,
      // Nomes de etiqueta, nunca dado do contato.
      reason: "Alterou as tags",
      evidence: lastroDaIa(input.actor),
      payload: { fields: ["tags"], adicionadas, removidas, via: input.via },
    });
    if (!atividade.ok) {
      logger.warn("[aplicarEtiquetas] atividade da timeline não gravada", {
        organization_id: organizationId,
        error: atividade.error,
      });
    }
  }

  if (evento && adicionadas.length > 0) {
    const { error: emitErr } = await supabase.rpc("emit_event", {
      p_event_type: evento.eventType,
      p_entity_kind: evento.entityKind,
      p_entity_id: alvoId,
      p_payload: { added_tags: adicionadas, tags: proximas, service_origin: origemDoAtendimento },
      p_metadata: { request_id: input.requestId, ...a.metadataActor, via: input.via },
      p_organization_id: organizationId,
    });
    if (emitErr) {
      logger.error("[aplicarEtiquetas] emit_event falhou", {
        organization_id: organizationId,
        event_type: evento.eventType,
        error: emitErr.message,
      });
    }
  }

  return { tags: proximas, adicionadas };
}

export interface VocabularioDaIa {
  /** A régua vale nesta empresa (novo visual)? Desligada, a IA aplica como antes. */
  ativa: boolean;
  /** Chaves (`lower(trim)`) marcadas "IA aplica sozinha". */
  iaAplica: Set<string>;
  /** Chaves das etiquetas pedidas que existem no vocabulário da tela. */
  noVocabulario: Set<string>;
}

/**
 * O que a IA pode fazer com cada etiqueta pedida. O vocabulário é o da tela de
 * Etiquetas: o que está em `settings` resolve de cara; o resto (em uso, regras)
 * pergunta à MESMA leitura da tela (`fn_vocabulario_de_tags_pagina`), uma busca
 * por etiqueta — no máximo 20, o teto de etiquetas por alvo.
 */
export async function vocabularioDaIa(
  supabase: SupabaseClient,
  organizationId: string,
  pedidas: readonly string[],
  /** A aprovação revalida o vocabulário mesmo com a régua desligada. */
  opts: { mesmoInativa?: boolean } = {},
): Promise<VocabularioDaIa> {
  const { data: org, error } = await supabase
    .from("organizations")
    .select("settings")
    .eq("id", organizationId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const settings = (org as { settings?: unknown } | null)?.settings ?? null;
  const ativa = regraDaIaAtiva(settings, env.REDESIGN_HIPERBOLD);
  const iaAplica = etiquetasQueAIaAplica(settings);
  const emSettings = chavesDoVocabularioEmSettings(settings);
  const noVocabulario = new Set<string>();
  if (!ativa && !opts.mesmoInativa) return { ativa, iaAplica, noVocabulario };

  for (const tag of pedidas) {
    const chave = tag.trim().toLowerCase();
    if (chave === "") continue;
    if (emSettings.has(chave)) {
      noVocabulario.add(chave);
      continue;
    }
    const { data: pagina, error: rpcErr } = await supabase.rpc("fn_vocabulario_de_tags_pagina", {
      p_org: organizationId,
      p_busca: chave,
      p_offset: 0,
      p_limit: 200,
    });
    if (rpcErr) throw new Error(rpcErr.message);
    const itens = ((pagina as { items?: Array<{ tag?: unknown }> } | null)?.items ?? []) as Array<{ tag?: unknown }>;
    if (itens.some((i) => typeof i.tag === "string" && i.tag.trim().toLowerCase() === chave)) noVocabulario.add(chave);
  }
  return { ativa, iaAplica, noVocabulario };
}

/**
 * Grava as sugestões da IA. Uma pendente por alvo + etiqueta (índice único
 * parcial): a repetida (23505) conta como "já sugerida", nunca como erro.
 */
export async function registrarSugestoesDeEtiqueta(
  supabase: SupabaseClient,
  p: {
    organizationId: string;
    alvo: AlvoDeEtiqueta;
    alvoId: string;
    tags: readonly string[];
    agentId: string | null;
  },
): Promise<{ registradas: string[]; jaPendentes: string[]; jaTinha: string[] }> {
  const coluna = p.alvo === "lead" ? "lead_id" : p.alvo === "contact" ? "contact_id" : "conversation_id";
  // A FK só prova que o alvo existe, não que é DESTA organização: confere antes.
  const { data: alvo, error: alvoErr } = await supabase
    .from(TABELA[p.alvo])
    .select("id, tags")
    .eq("id", p.alvoId)
    .eq("organization_id", p.organizationId)
    .maybeSingle();
  if (alvoErr) throw new Error(alvoErr.message);
  if (!alvo) throw new Error("target_not_found");
  // O alvo já tem a etiqueta: não há o que sugerir.
  const atuais = new Set(normalizarTags((alvo as { tags?: string[] | null }).tags ?? []));
  const registradas: string[] = [];
  const jaPendentes: string[] = [];
  const jaTinha: string[] = [];
  for (const tag of p.tags) {
    if (atuais.has(tag)) {
      jaTinha.push(tag);
      continue;
    }
    const { error } = await supabase.from("ai_tag_suggestions").insert({
      organization_id: p.organizationId,
      [coluna]: p.alvoId,
      tag,
      proposed_by_agent_id: p.agentId,
    });
    if (!error) registradas.push(tag);
    else if (error.code === "23505") jaPendentes.push(tag);
    else throw new Error(error.message);
  }
  return { registradas, jaPendentes, jaTinha };
}
