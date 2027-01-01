/**
 * A escrita de etiquetas no CONTATO — parte 2a da unificação das etiquetas no
 * contato (decisão do dono: a etiqueta mora na PESSOA; o negócio mostra as do
 * contato somadas às próprias, `tags_efetivas`, migration 1180).
 *
 * Quem grava etiqueta a partir de um NEGÓCIO que tem contato (o PATCH e a
 * criação de `/api/v1/leads`, o lote de etiquetas do funil) passa por aqui, e
 * não mais por `crm_leads.tags`. Negócio SEM contato continua com as próprias
 * etiquetas, pelo caminho antigo — este módulo não é chamado para ele.
 *
 * Regras:
 * - Normaliza (`normalizarTags`: aparar, minúsculas, cortar em 40, sem repetir)
 *   ANTES de chamar o banco: `fn_contato_adicionar_etiquetas` (0682) compara
 *   texto exato e juntaria "vip" ao "VIP" legado.
 * - Teto de 20 etiquetas no contato, contado contra as etiquetas DO CONTATO
 *   (não a lista efetiva). O que não cabe volta em `recusadas_por_teto`, nunca é
 *   descartado em silêncio. A conferência é pela leitura: uma escrita
 *   concorrente pode passar do teto por pouco, nunca perder etiqueta.
 * - Remover antes de acrescentar (`alterarEtiquetasDoContato`), para a troca
 *   de uma etiqueta num contato cheio caber.
 * - A escrita é atômica no banco (`fn_contato_adicionar_etiquetas` e
 *   `fn_contato_remover_etiquetas`, ambas `security definer`, só service_role).
 *
 * Eventos (só quando algo foi DE FATO acrescentado), nesta ordem:
 * - `lead.tag_added` (entidade: o negócio de `contexto.leadId`), quando a
 *   escrita veio de um negócio — é o gatilho que as automações de negócio leem;
 * - `contact.tag_added` (entidade: o contato), sempre — sem `par_lead_id` se o
 *   do negócio falhou ao ser emitido.
 * Os dois levam o mesmo `tag_write_id` (uuid), o metadata de `contexto` (ator,
 * `request_id`, `via`, `caused_by_rule`, `caused_by_automation`,
 * `origin_proven`…), e o do contato leva `par_lead_id` — é o que permite a quem
 * consome casar o par e não disparar duas vezes pela mesma escrita.
 *
 * Tenancy: o cliente é o ADMIN (service role). Toda leitura filtra
 * `organization_id`, e a função do banco recebe `p_org` — a organização vem de
 * quem chama, de fonte confiável, nunca do corpo.
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { observeServiceOrigin } from "@/lib/atendimento/origem";
import { etiquetasEfetivas } from "@/lib/contacts/etiquetas-efetivas";
import { normalizarTags } from "@/lib/contacts/tag-normalizada";
import { logger } from "@/lib/logger";
import { FalhaInternaError } from "@/lib/mcp/falha-interna";

/** O teto de etiquetas de um contato (o mesmo de `conversationTagsSchema`). */
export const TETO_DE_ETIQUETAS_DO_CONTATO = 20;

export interface ContextoDaEscritaDeEtiqueta {
  /** O negócio de onde a escrita partiu: emite também `lead.tag_added` nele. */
  leadId?: string | null;
  /** De onde veio (`bulk`, `mcp`…): vai no metadata dos dois eventos. */
  via?: string | null;
  /** Ator, `request_id`, `caused_by_rule`, `origin_proven`…: copiado aos eventos. */
  metadata?: Record<string, unknown>;
  /** A origem do atendimento, quando quem chama já a tem (`ctx.serviceOrigin`). */
  serviceOrigin?: unknown;
}

export interface EntradaDaEscritaDeEtiqueta {
  supabase: SupabaseClient;
  organizationId: string;
  contactId: string;
  tags: readonly string[];
  contexto?: ContextoDaEscritaDeEtiqueta;
}

export interface ResultadoDaEscritaDeEtiqueta {
  /** As etiquetas do contato DEPOIS da escrita, como o banco as guarda. */
  tags: string[];
  adicionadas: string[];
  removidas: string[];
  recusadas_por_teto: string[];
}

/** Lançado quando o contato não existe nesta organização. */
export class ContatoDaEtiquetaNaoEncontrado extends Error {
  constructor() {
    super("contact_not_found");
    this.name = "ContatoDaEtiquetaNaoEncontrado";
  }
}

/**
 * O detalhe do banco fica no log: quem chama (inclusive o MCP) devolve a mensagem do erro a quem pediu.
 * A CLASSE é o que diz ao agente de IA que isto é falha interna, e não recusa (`falhaInternaParaOModelo`).
 */
function falhaNasEtiquetas(organizationId: string, etapa: string, erro: { message: string }): Error {
  logger.error("[etiquetas-do-contato] falha do banco", { organization_id: organizationId, etapa, error: erro.message });
  return new FalhaInternaError("Não foi possível ler ou gravar as etiquetas agora. Tente de novo.");
}

async function lerContatoDaEtiqueta(
  supabase: SupabaseClient,
  organizationId: string,
  contactId: string,
): Promise<{ tags: string[]; anonimizado: boolean }> {
  const { data, error } = await supabase
    .from("contacts")
    .select("id, tags, is_anonymized")
    .eq("organization_id", organizationId)
    .eq("id", contactId)
    .maybeSingle();
  if (error) throw falhaNasEtiquetas(organizationId, "ler o contato", error);
  if (!data) throw new ContatoDaEtiquetaNaoEncontrado();
  const linha = data as { tags?: unknown; is_anonymized?: unknown };
  const tags = Array.isArray(linha.tags) ? linha.tags.filter((t): t is string => typeof t === "string") : [];
  return { tags, anonimizado: linha.is_anonymized === true };
}

/** As etiquetas do contato como o banco as guarda. Lança `ContatoDaEtiquetaNaoEncontrado`. */
export async function lerEtiquetasDoContato(
  supabase: SupabaseClient,
  organizationId: string,
  contactId: string,
): Promise<string[]> {
  return (await lerContatoDaEtiqueta(supabase, organizationId, contactId)).tags;
}

function listaDoRetorno(valor: unknown, padrao: string[]): string[] {
  return Array.isArray(valor) ? valor.map(String) : padrao;
}

export interface EventoDeEtiqueta {
  eventType: "contact.tag_added" | "lead.tag_added";
  entityKind: "contact" | "crm_lead";
  entityId: string;
  payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
}

/**
 * O PAR de eventos de uma escrita de etiqueta no contato, puro (sem banco):
 * `contact.tag_added` sempre e `lead.tag_added` quando a escrita veio de um
 * negócio, os dois com o mesmo `tag_write_id`, e o do contato com `par_lead_id`.
 * Exportado para quem grava pelo pool do Postgres (o motor do agente) emitir
 * exatamente o mesmo par. `serviceOrigin` `undefined` = fora do payload (o
 * `emit_event` carimba no banco).
 */
export function parDeEventosDeEtiqueta(args: {
  contactId: string;
  leadId?: string | null;
  adicionadas: readonly string[];
  tagsDepois: readonly string[];
  serviceOrigin?: unknown;
  metadata?: Record<string, unknown>;
  via?: string | null;
  tagWriteId?: string;
}): EventoDeEtiqueta[] {
  const metadata: Record<string, unknown> = {
    ...(args.metadata ?? {}),
    ...(args.via ? { via: args.via } : {}),
    tag_write_id: args.tagWriteId ?? randomUUID(),
  };
  const leadId = args.leadId ?? null;
  const base: Record<string, unknown> = {
    added_tags: [...args.adicionadas],
    tags: [...args.tagsDepois],
    ...(args.serviceOrigin !== undefined ? { service_origin: args.serviceOrigin } : {}),
  };
  // O do NEGÓCIO sai PRIMEIRO: o do contato leva `par_lead_id`, e quem consome
  // (`escritaGemeaIniciaPeloNegocio`) cede a vez ao do negócio. Se o do negócio
  // falhar, quem emite manda o do contato SEM `par_lead_id`
  // (`semParDoNegocio`) — nunca um evento que cede a um gêmeo que não existe.
  const eventos: EventoDeEtiqueta[] = [];
  if (leadId) {
    eventos.push({
      eventType: "lead.tag_added",
      entityKind: "crm_lead",
      entityId: leadId,
      payload: { ...base, contact_id: args.contactId },
      metadata,
    });
  }
  eventos.push({
    eventType: "contact.tag_added",
    entityKind: "contact",
    entityId: args.contactId,
    payload: base,
    metadata: leadId ? { ...metadata, par_lead_id: leadId } : metadata,
  });
  return eventos;
}

async function emitirEventos(
  entrada: EntradaDaEscritaDeEtiqueta,
  adicionadas: string[],
  tagsDepois: string[],
): Promise<void> {
  const { supabase, organizationId, contactId } = entrada;
  const contexto = entrada.contexto ?? {};
  const serviceOrigin =
    contexto.serviceOrigin !== undefined
      ? contexto.serviceOrigin
      : await observeServiceOrigin(supabase, organizationId, contactId);
  const eventos = parDeEventosDeEtiqueta({
    contactId,
    leadId: contexto.leadId ?? null,
    adicionadas,
    tagsDepois,
    serviceOrigin,
    metadata: contexto.metadata,
    via: contexto.via,
  });
  let negocioFalhou = false;
  for (const ev of eventos) {
    const metadata = negocioFalhou && ev.eventType === "contact.tag_added" ? semParDoNegocio(ev.metadata) : ev.metadata;
    const { error } = await supabase.rpc("emit_event", {
      p_event_type: ev.eventType,
      p_entity_kind: ev.entityKind,
      p_entity_id: ev.entityId,
      p_payload: ev.payload,
      p_metadata: metadata,
      p_organization_id: organizationId,
    });
    if (error) {
      if (ev.eventType === "lead.tag_added") negocioFalhou = true;
      logger.error("[etiquetas-do-contato] emit_event falhou", {
        organization_id: organizationId,
        event_type: ev.eventType,
        error: error.message,
      });
    }
  }
}

/**
 * O metadata do evento do contato quando o do negócio NÃO saiu: sem
 * `par_lead_id`, o consumidor não cede a vez a um gêmeo que nunca chegou.
 */
export function semParDoNegocio(metadata: Record<string, unknown>): Record<string, unknown> {
  const { par_lead_id: _semPar, ...resto } = metadata;
  return resto;
}

/**
 * Acrescenta etiquetas ao contato. Lança `ContatoDaEtiquetaNaoEncontrado`
 * quando o contato não é desta organização.
 */
export async function adicionarEtiquetasAoContato(
  entrada: EntradaDaEscritaDeEtiqueta,
): Promise<ResultadoDaEscritaDeEtiqueta> {
  const { supabase, organizationId, contactId } = entrada;
  const lido = await lerContatoDaEtiqueta(supabase, organizationId, contactId);
  const atuaisCruas = lido.tags;
  // Contato ANONIMIZADO (LGPD): não ganha etiqueta nenhuma, em silêncio e sem
  // evento — a anonimização é irreversível, e uma etiqueta nova voltaria a
  // contar algo sobre a pessoa. A mesma guarda mora também DENTRO de
  // `fn_contato_adicionar_etiquetas` desde a migration 1220 (para quem a chama
  // direto); aqui ela poupa a chamada e o evento.
  if (lido.anonimizado) {
    return { tags: atuaisCruas, adicionadas: [], removidas: [], recusadas_por_teto: [] };
  }
  const atuais = normalizarTags(atuaisCruas);
  const novas = normalizarTags(entrada.tags).filter((t) => !atuais.includes(t));
  const espaco = Math.max(0, TETO_DE_ETIQUETAS_DO_CONTATO - atuais.length);
  const aceitas = novas.slice(0, espaco);
  const recusadas = novas.slice(espaco);

  if (aceitas.length === 0) {
    return { tags: atuaisCruas, adicionadas: [], removidas: [], recusadas_por_teto: recusadas };
  }

  const { data, error } = await supabase.rpc("fn_contato_adicionar_etiquetas", {
    p_org: organizationId,
    p_contato: contactId,
    p_etiquetas: aceitas,
  });
  if (error) throw falhaNasEtiquetas(organizationId, "acrescentar", error);
  // Nulo = o contato sumiu (ou não é desta organização) entre ler e gravar.
  if (!data) throw new ContatoDaEtiquetaNaoEncontrado();
  const r = data as { tags?: unknown; adicionadas?: unknown };
  const tags = listaDoRetorno(r.tags, [...atuaisCruas, ...aceitas]);
  const adicionadas = listaDoRetorno(r.adicionadas, aceitas);

  if (adicionadas.length > 0) await emitirEventos(entrada, adicionadas, tags);
  return { tags, adicionadas, removidas: [], recusadas_por_teto: recusadas };
}

/**
 * Remove etiquetas do contato (comparação sem caixa e sem espaço nas pontas,
 * como a função do banco). Não emite evento: não existe "perdeu etiqueta".
 */
export async function removerEtiquetasDoContato(
  entrada: EntradaDaEscritaDeEtiqueta,
): Promise<ResultadoDaEscritaDeEtiqueta> {
  const { supabase, organizationId, contactId } = entrada;
  const pedidas = normalizarTags(entrada.tags);
  if (pedidas.length === 0) {
    const tags = await lerEtiquetasDoContato(supabase, organizationId, contactId);
    return { tags, adicionadas: [], removidas: [], recusadas_por_teto: [] };
  }
  const { data, error } = await supabase.rpc("fn_contato_remover_etiquetas", {
    p_org: organizationId,
    p_contato: contactId,
    p_etiquetas: pedidas,
  });
  if (error) throw falhaNasEtiquetas(organizationId, "remover", error);
  if (!data) throw new ContatoDaEtiquetaNaoEncontrado();
  const r = data as { tags?: unknown; removidas?: unknown };
  return {
    tags: listaDoRetorno(r.tags, []),
    adicionadas: [],
    removidas: normalizarTags(listaDoRetorno(r.removidas, [])),
    recusadas_por_teto: [],
  };
}

/**
 * Remove e depois acrescenta, numa chamada: a troca de etiqueta num contato
 * cheio cabe. Os eventos são os de `adicionarEtiquetasAoContato`.
 */
export async function alterarEtiquetasDoContato(
  entrada: Omit<EntradaDaEscritaDeEtiqueta, "tags"> & {
    adicionar: readonly string[];
    remover: readonly string[];
  },
): Promise<ResultadoDaEscritaDeEtiqueta> {
  const { adicionar, remover, ...resto } = entrada;
  const remocao =
    normalizarTags(remover).length > 0 ? await removerEtiquetasDoContato({ ...resto, tags: remover }) : null;
  if (normalizarTags(adicionar).length === 0) {
    const tags = remocao ? remocao.tags : await lerEtiquetasDoContato(resto.supabase, resto.organizationId, resto.contactId);
    return { tags, adicionadas: [], removidas: remocao?.removidas ?? [], recusadas_por_teto: [] };
  }
  const adicao = await adicionarEtiquetasAoContato({ ...resto, tags: adicionar });
  return { ...adicao, removidas: remocao?.removidas ?? [] };
}

/**
 * O plano de uma lista INTEIRA vinda de um negócio com contato (o PATCH manda a
 * lista que viu, e o que o cliente vê é a lista EFETIVA — contato + negócio).
 * Diferença contra a efetiva, normalizada dos dois lados; o teto é medido
 * contra o que o CONTATO terá depois.
 */
export function planoDaListaInteira(args: {
  pedidas: readonly string[];
  doContato: readonly string[];
  doNegocio: readonly string[];
}): { adicionar: string[]; remover: string[]; contatoDepois: string[] } {
  const pedidas = normalizarTags(args.pedidas);
  const contato = normalizarTags(args.doContato);
  const efetivas = normalizarTags([...args.doContato, ...args.doNegocio]);
  const adicionar = pedidas.filter((t) => !efetivas.includes(t));
  const remover = efetivas.filter((t) => !pedidas.includes(t));
  const contatoDepois = [...contato.filter((t) => !remover.includes(t)), ...adicionar];
  return { adicionar, remover, contatoDepois };
}

export type EscritaPeloNegocio =
  | { caminho: "sem_negocio" }
  | { caminho: "sem_contato"; tagsDoNegocio: string[] }
  | ({
      caminho: "contato";
      contactId: string;
      tagsDoNegocio: string[];
      /** A lista efetiva do negócio DEPOIS da escrita (contato + negócio). */
      efetivas: string[];
    } & ResultadoDaEscritaDeEtiqueta);

/**
 * A escrita de etiquetas que parte de um NEGÓCIO (parte 2b): automação,
 * ferramenta da IA, regra antiga, recadastro. Negócio com contato grava no
 * CONTATO, acrescentando só o que a lista EFETIVA (contato + negócio) ainda não
 * tem — uma etiqueta antiga da coluna do negócio não é reacrescentada nem volta
 * a disparar "ganhou etiqueta" — e removendo só o que foi pedido. Nunca monta
 * uma lista inteira: quem chama diz o que pôr e o que tirar, e as etiquetas do
 * contato que ele não citou ficam onde estão.
 *
 * Negócio sem contato (ou com um contato que não se lê nesta organização)
 * devolve `sem_contato` (com a coluna crua) e NÃO grava:
 * quem chama segue o caminho antigo. `soNegocioAberto` trata negócio fechado
 * como inexistente (`sem_negocio`). `conferirTeto` recebe a lista que o contato
 * terá e pode lançar antes de qualquer escrita (o `ZodError` do MCP).
 */
export async function alterarEtiquetasPeloNegocio(entrada: {
  supabase: SupabaseClient;
  organizationId: string;
  leadId: string;
  adicionar: readonly string[];
  remover: readonly string[];
  contexto?: Omit<ContextoDaEscritaDeEtiqueta, "leadId">;
  soNegocioAberto?: boolean;
  conferirTeto?: (contatoDepois: string[]) => void;
}): Promise<EscritaPeloNegocio> {
  const { supabase, organizationId, leadId } = entrada;
  const { data: lead, error } = await supabase
    .from("crm_leads")
    .select("id, contact_id, tags, status")
    .eq("organization_id", organizationId)
    .eq("id", leadId)
    .maybeSingle();
  if (error) throw falhaNasEtiquetas(organizationId, "ler o negócio", error);
  const linha = lead as { contact_id?: string | null; tags?: unknown; status?: string | null } | null;
  if (!linha) return { caminho: "sem_negocio" };
  if (entrada.soNegocioAberto && linha.status !== "open") return { caminho: "sem_negocio" };
  const tagsDoNegocio = Array.isArray(linha.tags)
    ? linha.tags.filter((t): t is string => typeof t === "string")
    : [];
  const contactId = linha.contact_id ?? null;
  if (!contactId) return { caminho: "sem_contato", tagsDoNegocio };

  // Contato ilegível nesta organização (apagado entre as leituras, ou um
  // `contact_id` que não aponta para um contato desta organização): o negócio é
  // tratado como sem contato e segue pelo caminho antigo — nunca grava etiqueta
  // num contato que não se leu.
  let doContatoCruas: string[];
  try {
    doContatoCruas = await lerEtiquetasDoContato(supabase, organizationId, contactId);
  } catch (erro) {
    if (erro instanceof ContatoDaEtiquetaNaoEncontrado) return { caminho: "sem_contato", tagsDoNegocio };
    throw erro;
  }
  const doContato = normalizarTags(doContatoCruas);
  const efetivasAntes = etiquetasEfetivas(doContatoCruas, tagsDoNegocio);
  const adicionar = normalizarTags(entrada.adicionar).filter((t) => !efetivasAntes.includes(t));
  const remover = normalizarTags(entrada.remover).filter((t) => doContato.includes(t));
  const contatoDepois = [...doContato.filter((t) => !remover.includes(t)), ...adicionar];
  entrada.conferirTeto?.(contatoDepois);

  if (adicionar.length === 0 && remover.length === 0) {
    return {
      caminho: "contato",
      contactId,
      tagsDoNegocio,
      efetivas: efetivasAntes,
      tags: doContatoCruas,
      adicionadas: [],
      removidas: [],
      recusadas_por_teto: [],
    };
  }
  const r = await alterarEtiquetasDoContato({
    supabase,
    organizationId,
    contactId,
    adicionar,
    remover,
    contexto: { ...(entrada.contexto ?? {}), leadId },
  });
  return {
    caminho: "contato",
    contactId,
    tagsDoNegocio,
    efetivas: etiquetasEfetivas(r.tags, tagsDoNegocio),
    ...r,
  };
}
