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
import { normalizarTag, normalizarTags } from "@/lib/contacts/tag-normalizada";
import { emitLeadActivity, type ActivityEvidence } from "@/lib/leads/activity-emitter";
import { logger } from "@/lib/logger";
import { env } from "@/lib/env";
import { conversationTagsSchema } from "@/lib/schemas/messaging";
import { etiquetasEfetivas } from "@/lib/contacts/etiquetas-efetivas";
import {
  alterarEtiquetasDoContato,
  alterarEtiquetasPeloNegocio,
  ContatoDaEtiquetaNaoEncontrado,
  type EscritaPeloNegocio,
} from "@/lib/tags/etiquetas-do-contato";
import {
  chaveIaAplica,
  chavesDoVocabularioEmSettings,
  classificarEtiquetasDaIa,
  etiquetasQueAIaAplica,
  regraDaIaAtiva,
} from "@/lib/tags/ia-aplica";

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
  /**
   * Junção ATÔMICA no banco (`fn_lead_adicionar_etiquetas` /
   * `fn_contato_adicionar_etiquetas`), para a aprovação de sugestão: duas
   * aprovações simultâneas no mesmo alvo não perdem uma etiqueta. Só vale para
   * negócio e contato, e só sem `remover`; conversa não tem função irmã e segue
   * pelo ler-juntar-gravar.
   */
  atomica?: boolean;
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
export async function aplicarEtiquetas(
  input: AplicarEtiquetasInput,
  /** Uso interno: o contato do negócio não se leu — grava na coluna do negócio. */
  opcoes: { semContato?: boolean } = {},
): Promise<{ tags: string[]; adicionadas: string[] }> {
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

  // ── NEGÓCIO COM CONTATO: a etiqueta mora no CONTATO (parte 2b) ───────────
  // Pôr acrescenta no contato só o que a lista efetiva ainda não tem; tirar
  // tira do contato só o que foi pedido. As etiquetas do contato que a chamada
  // não citou nunca saem. O teto (o `ZodError` que a rota traduz) é medido
  // contra o que o CONTATO terá. O par de eventos sai do módulo do contato.
  if (alvo === "lead" && row.contact_id && !opcoes.semContato) {
    return aplicarNoContatoDoNegocio(input, row.contact_id);
  }
  // ── CONTATO: pelo módulo do contato (guarda do anonimizado, teto, eventos) ──
  if (alvo === "contact") return aplicarNoContato(input, row.tags ?? []);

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
  const contatoDoAlvo = row.contact_id ?? null;
  const origemDoAtendimento =
    evento && adicionadas.length > 0 ? await observeServiceOrigin(supabase, organizationId, contatoDoAlvo) : null;

  let gravadas = proximas;
  let novas = adicionadas;
  if (input.atomica && alvo !== "conversation" && removidas.length === 0) {
    // A junção acontece DENTRO do UPDATE da função, sobre a linha vigente. O teto
    // de 20 já foi conferido acima contra a leitura (o `ZodError` é o que a rota
    // traduz); uma escrita concorrente pode passar dele por uma etiqueta, nunca
    // perder outra. Sem nada novo (a etiqueta já estava, em qualquer caixa), não há
    // escrita — a função juntaria "vip" ao "VIP" legado.
    if (adicionadas.length > 0) {
      // Só negócio SEM contato chega aqui (contato e negócio com contato saíram acima).
      const { data: juncao, error: rpcErr } = await supabase.rpc("fn_lead_adicionar_etiquetas", {
        p_org: organizationId,
        p_lead: alvoId,
        p_etiquetas: adicionadas,
      });
      if (rpcErr) throw new Error(rpcErr.message);
      // Nulo = a linha sumiu (ou não é desta organização) entre a leitura e a escrita.
      if (!juncao) throw new Error("target_not_found");
      const r = juncao as { tags?: unknown; adicionadas?: unknown };
      gravadas = Array.isArray(r.tags) ? r.tags.map(String) : proximas;
      novas = Array.isArray(r.adicionadas) ? r.adicionadas.map(String) : adicionadas;
    }
  } else {
    const { error: updateErr } = await supabase
      .from(tabela)
      .update({ tags: proximas })
      .eq("id", alvoId)
      .eq("organization_id", organizationId);
    if (updateErr) throw new Error(updateErr.message);
  }

  const a = metadataDoAtor(input.actor);
  await audit({
    action: ACAO_DE_AUDIT[alvo],
    actorUserId: a.actorUserId,
    actorApiTokenId: input.apiTokenId,
    organizationId,
    resourceType: alvo,
    resourceId: alvoId,
    requestId: input.requestId,
    metadata: { ...a.metadataActor, tags: gravadas, via: input.via },
  });

  // A timeline do negócio diz QUEM mudou as etiquetas: a IA (anel e nome) ou a
  // pessoa que aprovou a sugestão. Pessoa e integração pela MCP seguem como antes
  // (sem atividade). Fire-and-forget: a atividade não desfaz a escrita.
  const contaNaTimeline = input.actor.type === "ai_agent" || input.via === "sugestao_aprovada";
  if (alvo === "lead" && contaNaTimeline && (novas.length > 0 || removidas.length > 0)) {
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
      payload: { fields: ["tags"], adicionadas: novas, removidas, via: input.via },
    });
    if (!atividade.ok) {
      logger.warn("[aplicarEtiquetas] atividade da timeline não gravada", {
        organization_id: organizationId,
        error: atividade.error,
      });
    }
  }

  if (evento && novas.length > 0) {
    const { error: emitErr } = await supabase.rpc("emit_event", {
      p_event_type: evento.eventType,
      p_entity_kind: evento.entityKind,
      p_entity_id: alvoId,
      p_payload: { added_tags: novas, tags: gravadas, service_origin: origemDoAtendimento },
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

  return { tags: gravadas, adicionadas: novas };
}

async function aplicarNoContatoDoNegocio(
  input: AplicarEtiquetasInput,
  contactId: string,
): Promise<{ tags: string[]; adicionadas: string[] }> {
  const { supabase, organizationId, alvoId } = input;
  const a = metadataDoAtor(input.actor);
  const escrita: EscritaPeloNegocio = await alterarEtiquetasPeloNegocio({
    supabase,
    organizationId,
    leadId: alvoId,
    adicionar: input.adicionar,
    remover: input.remover,
    contexto: { via: input.via, metadata: { request_id: input.requestId, ...a.metadataActor } },
    conferirTeto: (contatoDepois) => {
      conversationTagsSchema.parse(contatoDepois);
    },
  });
  if (escrita.caminho === "sem_negocio") throw new Error("target_not_found");
  if (escrita.caminho === "sem_contato") {
    // O contato foi desligado entre as duas leituras (ou não se lê nesta
    // organização): o caminho antigo, na coluna do negócio — sem voltar a
    // tentar o contato, que entraria em laço.
    return aplicarEtiquetas(input, { semContato: true });
  }
  const { adicionadas, removidas, efetivas } = escrita;

  await audit({
    action: ACAO_DE_AUDIT.lead,
    actorUserId: a.actorUserId,
    actorApiTokenId: input.apiTokenId,
    organizationId,
    resourceType: "lead",
    resourceId: alvoId,
    requestId: input.requestId,
    metadata: { ...a.metadataActor, tags: efetivas, via: input.via, contact_id: contactId, no_contato: true },
  });

  const contaNaTimeline = input.actor.type === "ai_agent" || input.via === "sugestao_aprovada";
  if (contaNaTimeline && (adicionadas.length > 0 || removidas.length > 0)) {
    const atividade = await emitLeadActivity(supabase, {
      organizationId,
      leadId: alvoId,
      contactId,
      type: "lead_edited",
      sourceModule: input.via === "mcp" ? "mcp" : "ai_tag_suggestions",
      sourceId: alvoId,
      actor: input.actor,
      reason: "Alterou as tags",
      evidence: lastroDaIa(input.actor),
      payload: { fields: ["tags"], adicionadas, removidas, via: input.via, no_contato: true },
    });
    if (!atividade.ok) {
      logger.warn("[aplicarEtiquetas] atividade da timeline não gravada", {
        organization_id: organizationId,
        error: atividade.error,
      });
    }
  }
  return { tags: efetivas, adicionadas };
}

/**
 * Alvo CONTATO: o plano (dedup + teto de 20, o `ZodError` que a rota traduz) é
 * feito aqui contra a leitura; a escrita é o delta, pelo módulo do contato —
 * que tem a guarda do contato ANONIMIZADO (LGPD), a junção atômica no banco e o
 * evento `contact.tag_added`. Chamar `fn_contato_adicionar_etiquetas` (ou
 * gravar a lista inteira) direto daqui pulava a guarda, e a lista inteira
 * perdia a etiqueta de uma escrita concorrente.
 */
async function aplicarNoContato(
  input: AplicarEtiquetasInput,
  gravadas: readonly string[],
): Promise<{ tags: string[]; adicionadas: string[] }> {
  const { supabase, organizationId, alvoId } = input;
  const removerSet = new Set(input.remover);
  const atuais = normalizarTags(gravadas);
  const proximas = conversationTagsSchema.parse([...atuais, ...input.adicionar].filter((t) => !removerSet.has(t)));
  const a = metadataDoAtor(input.actor);
  let escrita: Awaited<ReturnType<typeof alterarEtiquetasDoContato>>;
  try {
    escrita = await alterarEtiquetasDoContato({
      supabase,
      organizationId,
      contactId: alvoId,
      adicionar: proximas.filter((t) => !atuais.includes(t)),
      remover: atuais.filter((t) => !proximas.includes(t)),
      contexto: { via: input.via, metadata: { request_id: input.requestId, ...a.metadataActor } },
    });
  } catch (erro) {
    if (erro instanceof ContatoDaEtiquetaNaoEncontrado) throw new Error("target_not_found");
    throw erro;
  }

  await audit({
    action: ACAO_DE_AUDIT.contact,
    actorUserId: a.actorUserId,
    actorApiTokenId: input.apiTokenId,
    organizationId,
    resourceType: "contact",
    resourceId: alvoId,
    requestId: input.requestId,
    metadata: { ...a.metadataActor, tags: escrita.tags, via: input.via },
  });
  return { tags: escrita.tags, adicionadas: escrita.adicionadas };
}

export interface VocabularioDaIa {
  /** A régua vale nesta empresa (novo visual)? Desligada, a IA aplica como antes. */
  ativa: boolean;
  /** Chaves (`chaveIaAplica`) marcadas "IA aplica sozinha" (`settings.tags_ia_aplica`). */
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
 * A tabela da fila não existe: imagem nova rodando antes da migration 1046. Pelo
 * pool é `42P01`; pelo PostgREST, `PGRST205` (tabela fora do cache do schema).
 * Nesse caso a régua está INATIVA e a IA aplica como antes — sugestão sem fila
 * seria etiqueta perdida.
 */
export function filaAusente(erro: { code?: string } | null | undefined): boolean {
  return erro?.code === "42P01" || erro?.code === "PGRST205";
}

/** Janela em que uma recusa da equipe impede a IA de sugerir de novo (M4). */
export const DIAS_DE_RECUSA_QUE_VALEM = 30;

export interface SugestoesRegistradas {
  registradas: string[];
  jaPendentes: string[];
  jaTinha: string[];
  /** A equipe recusou esta etiqueta neste alvo nos últimos 30 dias: não renasce. */
  recusadasPelaEquipe: string[];
  /** A fila não existe (imagem antes da migration): nada registrado, régua inativa. */
  semFila: boolean;
}

/**
 * Grava as sugestões da IA. Uma pendente por alvo + etiqueta (índice único
 * parcial): a repetida (23505) conta como "já sugerida", nunca como erro. A
 * recusada pela equipe nos últimos 30 dias, no mesmo alvo, não renasce — a mesma
 * chave do índice (alvo + `lower(btrim(tag))`).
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
): Promise<SugestoesRegistradas> {
  const coluna = p.alvo === "lead" ? "lead_id" : p.alvo === "contact" ? "contact_id" : "conversation_id";
  const saida: SugestoesRegistradas = { registradas: [], jaPendentes: [], jaTinha: [], recusadasPelaEquipe: [], semFila: false };
  // A FK só prova que o alvo existe, não que é DESTA organização: confere antes.
  const { data: alvo, error: alvoErr } = await supabase
    .from(TABELA[p.alvo])
    .select(p.alvo === "lead" ? "id, tags, contact_id" : "id, tags")
    .eq("id", p.alvoId)
    .eq("organization_id", p.organizationId)
    .maybeSingle();
  if (alvoErr) throw new Error(alvoErr.message);
  if (!alvo) throw new Error("target_not_found");
  // O alvo já tem a etiqueta: não há o que sugerir. No negócio, "já tem" é a
  // lista EFETIVA (contato + negócio): a do contato também vale para ele.
  const linhaDoAlvo = alvo as unknown as { tags?: string[] | null; contact_id?: string | null };
  let tagsDoContato: string[] | null = null;
  if (p.alvo === "lead" && linhaDoAlvo.contact_id) {
    const { data: contato, error: contatoErr } = await supabase
      .from("contacts")
      .select("tags")
      .eq("id", linhaDoAlvo.contact_id)
      .eq("organization_id", p.organizationId)
      .maybeSingle();
    if (contatoErr) throw new Error(contatoErr.message);
    tagsDoContato = (contato as { tags?: string[] | null } | null)?.tags ?? null;
  }
  const atuais = new Set(etiquetasEfetivas(tagsDoContato, linhaDoAlvo.tags ?? []));
  const aSugerir: string[] = [];
  for (const tag of p.tags) {
    if (atuais.has(tag)) saida.jaTinha.push(tag);
    else aSugerir.push(tag);
  }
  if (aSugerir.length === 0) return saida;

  const desde = new Date(Date.now() - DIAS_DE_RECUSA_QUE_VALEM * 24 * 60 * 60 * 1000).toISOString();
  const { data: recusadas, error: recusaErr } = await supabase
    .from("ai_tag_suggestions")
    .select("tag")
    .eq("organization_id", p.organizationId)
    .eq(coluna, p.alvoId)
    .eq("status", "dismissed")
    .gte("decided_at", desde)
    .limit(500);
  if (recusaErr) {
    if (filaAusente(recusaErr)) return { ...saida, semFila: true };
    throw new Error(recusaErr.message);
  }
  const chavesRecusadas = new Set(
    ((recusadas ?? []) as Array<{ tag?: unknown }>)
      .map((r) => (typeof r.tag === "string" ? r.tag.trim().toLowerCase() : ""))
      .filter((c) => c !== ""),
  );

  for (const tag of aSugerir) {
    if (chavesRecusadas.has(tag.trim().toLowerCase())) {
      saida.recusadasPelaEquipe.push(tag);
      continue;
    }
    const { error } = await supabase.from("ai_tag_suggestions").insert({
      organization_id: p.organizationId,
      [coluna]: p.alvoId,
      tag,
      proposed_by_agent_id: p.agentId,
    });
    if (!error) saida.registradas.push(tag);
    else if (error.code === "23505") saida.jaPendentes.push(tag);
    else if (filaAusente(error)) return { ...saida, registradas: [], jaPendentes: [], semFila: true };
    else throw new Error(error.message);
  }
  return saida;
}

export interface EtiquetasDaIaDecididas {
  /** A régua vale (novo visual e fila existente)? Desligada, `aplicar` traz tudo. */
  ativa: boolean;
  aplicar: string[];
  sugerir: string[];
  recusar: string[];
}

/**
 * A régua inteira para um `add` do agente de IA: lê o vocabulário, separa em
 * aplicar / sugerir / recusar e, quando há o que não aplicar, confere que a fila
 * existe (`filaAusente`: imagem antes da migration = régua inativa, aplica tudo).
 * É a MESMA decisão para `crm_manage_tags`, `crm_update_lead` e `crm_create_lead`.
 */
export async function decidirEtiquetasDaIa(
  supabase: SupabaseClient,
  organizationId: string,
  pedidas: readonly string[],
): Promise<EtiquetasDaIaDecididas> {
  const inativa = { ativa: false, aplicar: [...pedidas], sugerir: [], recusar: [] };
  if (pedidas.length === 0) return inativa;
  const vocabulario = await vocabularioDaIa(supabase, organizationId, pedidas);
  if (!vocabulario.ativa) return inativa;
  const r = classificarEtiquetasDaIa(pedidas, vocabulario.iaAplica, vocabulario.noVocabulario);
  if (r.sugerir.length > 0 || r.recusar.length > 0) {
    // GET com corpo, nunca `head: true`: a resposta de HEAD não traz o corpo com o
    // `PGRST205`, e a tabela ausente passaria por sucesso.
    const { error } = await supabase
      .from("ai_tag_suggestions")
      .select("id")
      .eq("organization_id", organizationId)
      .limit(1);
    if (error) {
      if (filaAusente(error)) return inativa;
      throw new Error(error.message);
    }
  }
  return { ativa: true, ...r };
}

/**
 * A régua para um `remove` do agente de IA. Desde a unificação das etiquetas no
 * contato, tirar uma etiqueta tira da PESSOA — de todos os negócios dela —, e a
 * IA não pode desfazer em silêncio o que a equipe marcou. Por isso, com a régua
 * ativa (a mesma ativação do `add`, `regraDaIaAtiva`), a IA só tira as
 * etiquetas marcadas "IA aplica sozinha"; as demais são RECUSADAS (não há fila
 * de sugestão de remoção) e voltam ao modelo com um aviso. Régua inativa
 * (visual antigo, onde a marca nem pode ser editada): remove como antes.
 */
export async function separarRemocaoDaIa(
  supabase: SupabaseClient,
  organizationId: string,
  pedidas: readonly string[],
): Promise<{ remover: string[]; recusadas: string[] }> {
  if (pedidas.length === 0) return { remover: [], recusadas: [] };
  const { data: org, error } = await supabase
    .from("organizations")
    .select("settings")
    .eq("id", organizationId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const settings = (org as { settings?: unknown } | null)?.settings ?? null;
  if (!regraDaIaAtiva(settings, env.REDESIGN_HIPERBOLD)) return { remover: [...pedidas], recusadas: [] };
  const iaAplica = etiquetasQueAIaAplica(settings);
  const remover: string[] = [];
  const recusadas: string[] = [];
  for (const tag of pedidas) (iaAplica.has(chaveIaAplica(tag)) ? remover : recusadas).push(tag);
  return { remover, recusadas };
}

/** O que o modelo lê quando a remoção foi recusada. */
export const AVISO_DE_REMOCAO_RECUSADA =
  "Remoção recusada: o agente de IA só tira etiquetas marcadas 'IA aplica sozinha'. " +
  "As demais ficam no contato; peça à equipe para tirar. Não diga ao cliente que tirou.";

export interface SugestoesDaIa {
  /** Registradas agora ou já pendentes. */
  sugeridas: string[];
  /** O alvo já tinha. */
  jaTinha: string[];
  /** Recusadas pela equipe nos últimos 30 dias: não foram sugeridas de novo. */
  recusadasPelaEquipe: string[];
  /** A fila sumiu no meio (régua inativa): foram aplicadas direto. */
  aplicadasSemFila: string[];
  /** As etiquetas gravadas no alvo, quando a aplicação direta aconteceu. */
  tags?: string[];
}

/**
 * Registra as sugestões do agente de IA num alvo e audita as novas. Se a fila não
 * existir (imagem antes da migration), aplica-as direto, como antes da 1046.
 */
export async function sugerirEtiquetasDaIa(p: {
  supabase: SupabaseClient;
  organizationId: string;
  requestId: string;
  actor: Actor;
  apiTokenId: string | null;
  alvo: AlvoDeEtiqueta;
  alvoId: string;
  tags: readonly string[];
}): Promise<SugestoesDaIa> {
  const vazio: SugestoesDaIa = { sugeridas: [], jaTinha: [], recusadasPelaEquipe: [], aplicadasSemFila: [] };
  if (p.tags.length === 0) return vazio;
  const r = await registrarSugestoesDeEtiqueta(p.supabase, {
    organizationId: p.organizationId,
    alvo: p.alvo,
    alvoId: p.alvoId,
    tags: p.tags,
    agentId: p.actor.type === "ai_agent" ? (p.actor.agent_id ?? null) : null,
  });
  if (r.semFila) {
    const { tags } = await aplicarEtiquetas({
      supabase: p.supabase,
      organizationId: p.organizationId,
      requestId: p.requestId,
      actor: p.actor,
      apiTokenId: p.apiTokenId,
      alvo: p.alvo,
      alvoId: p.alvoId,
      adicionar: p.tags,
      remover: [],
      via: "mcp",
    });
    return { ...vazio, aplicadasSemFila: [...p.tags], tags };
  }
  if (r.registradas.length > 0) {
    await audit({
      action: "tag_suggestion.created",
      actorUserId: null,
      actorApiTokenId: p.apiTokenId,
      organizationId: p.organizationId,
      resourceType: p.alvo,
      resourceId: p.alvoId,
      requestId: p.requestId,
      metadata: { actor_type: "ai_agent", actor_id: p.actor.id, tags: r.registradas, via: "mcp" },
    });
  }
  return {
    sugeridas: [...r.registradas, ...r.jaPendentes],
    jaTinha: r.jaTinha,
    recusadasPelaEquipe: r.recusadasPelaEquipe,
    aplicadasSemFila: [],
  };
}

/** O que o modelo lê junto do resultado, para não dizer ao cliente que marcou o que só sugeriu. */
export function avisosDaRegua(s: { sugeridas: string[]; recusadas: string[]; recusadasPelaEquipe: string[] }): Record<string, string> {
  return {
    ...(s.sugeridas.length > 0 ? { aviso: "As sugeridas NÃO foram aplicadas: a equipe decide em IA › Sugestões." } : {}),
    ...(s.recusadas.length > 0
      ? { aviso_recusadas: "Fora do vocabulário da organização. Use só etiquetas de crm_list_tags." }
      : {}),
    ...(s.recusadasPelaEquipe.length > 0
      ? {
          aviso_recusadas_pela_equipe:
            "Recusadas pela equipe neste registro nos últimos 30 dias: não foram sugeridas de novo. Não insista.",
        }
      : {}),
  };
}

/**
 * A régua para quem manda a LISTA INTEIRA de etiquetas (`crm_update_lead` e
 * `crm_create_lead` com `tags`), e não um `add`. Só o que a lista ACRESCENTA ao
 * que o alvo já tem passa por esta régua; o que ela TIRA passa pela régua de
 * remoção (`separarRemocaoDaIa`, a mesma do `crm_manage_tags`), chamada por quem
 * grava a lista inteira — no `crm_update_lead`, só no negócio sem contato (com
 * contato a lista da IA só acrescenta). Devolve a lista a gravar (sem as sugeridas e as recusadas) e
 * as duas sobras, já normalizadas, para `sugerirEtiquetasDaIa` depois da escrita.
 */
export async function separarListaDaIa(
  supabase: SupabaseClient,
  organizationId: string,
  lista: readonly string[],
  atuais: readonly string[],
): Promise<{ lista: string[]; sugerir: string[]; recusar: string[] }> {
  const jaTem = new Set(normalizarTags(atuais));
  const acrescentadas = normalizarTags(lista).filter((t) => !jaTem.has(t));
  const d = await decidirEtiquetasDaIa(supabase, organizationId, acrescentadas);
  if (!d.ativa || (d.sugerir.length === 0 && d.recusar.length === 0)) {
    return { lista: [...lista], sugerir: [], recusar: [] };
  }
  const fora = new Set([...d.sugerir, ...d.recusar]);
  return { lista: lista.filter((t) => !fora.has(normalizarTag(t))), sugerir: d.sugerir, recusar: d.recusar };
}
