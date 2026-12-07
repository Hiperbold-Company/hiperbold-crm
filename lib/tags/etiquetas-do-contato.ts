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
 * Eventos (só quando algo foi DE FATO acrescentado):
 * - `contact.tag_added` (entidade: o contato), sempre;
 * - `lead.tag_added` (entidade: o negócio de `contexto.leadId`), quando a
 *   escrita veio de um negócio — é o gatilho que as automações de negócio leem.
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
import { normalizarTags } from "@/lib/contacts/tag-normalizada";
import { logger } from "@/lib/logger";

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

async function lerEtiquetasDoContato(
  supabase: SupabaseClient,
  organizationId: string,
  contactId: string,
): Promise<string[]> {
  const { data, error } = await supabase
    .from("contacts")
    .select("id, tags")
    .eq("organization_id", organizationId)
    .eq("id", contactId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new ContatoDaEtiquetaNaoEncontrado();
  const tags = (data as { tags?: unknown }).tags;
  return Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : [];
}

function listaDoRetorno(valor: unknown, padrao: string[]): string[] {
  return Array.isArray(valor) ? valor.map(String) : padrao;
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
  const tagWriteId = randomUUID();
  const metadata: Record<string, unknown> = {
    ...(contexto.metadata ?? {}),
    ...(contexto.via ? { via: contexto.via } : {}),
    tag_write_id: tagWriteId,
  };
  const leadId = contexto.leadId ?? null;

  const emitir = async (
    eventType: "contact.tag_added" | "lead.tag_added",
    entityKind: "contact" | "crm_lead",
    entityId: string,
    payload: Record<string, unknown>,
    meta: Record<string, unknown>,
  ) => {
    const { error } = await supabase.rpc("emit_event", {
      p_event_type: eventType,
      p_entity_kind: entityKind,
      p_entity_id: entityId,
      p_payload: payload,
      p_metadata: meta,
      p_organization_id: organizationId,
    });
    if (error) {
      logger.error("[etiquetas-do-contato] emit_event falhou", {
        organization_id: organizationId,
        event_type: eventType,
        error: error.message,
      });
    }
  };

  await emitir(
    "contact.tag_added",
    "contact",
    contactId,
    { added_tags: adicionadas, tags: tagsDepois, service_origin: serviceOrigin },
    leadId ? { ...metadata, par_lead_id: leadId } : metadata,
  );
  if (leadId) {
    await emitir(
      "lead.tag_added",
      "crm_lead",
      leadId,
      { added_tags: adicionadas, tags: tagsDepois, service_origin: serviceOrigin, contact_id: contactId },
      metadata,
    );
  }
}

/**
 * Acrescenta etiquetas ao contato. Lança `ContatoDaEtiquetaNaoEncontrado`
 * quando o contato não é desta organização.
 */
export async function adicionarEtiquetasAoContato(
  entrada: EntradaDaEscritaDeEtiqueta,
): Promise<ResultadoDaEscritaDeEtiqueta> {
  const { supabase, organizationId, contactId } = entrada;
  const atuaisCruas = await lerEtiquetasDoContato(supabase, organizationId, contactId);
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
  if (error) throw new Error(error.message);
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
  if (error) throw new Error(error.message);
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
