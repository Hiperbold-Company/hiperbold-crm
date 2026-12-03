/**
 * A RODADA que importa um lote do histórico do app WhatsApp Business (coexistência, D-172).
 *
 * O lote foi capturado cru pela rota do webhook (`historico-captura.ts`); aqui ele é lido
 * (`lerLoteDoHistorico`) e gravado SEM nenhum efeito de mensagem nova, no padrão do importador do
 * WAHA (`lib/channels/historico/rodada.ts`, #999):
 *
 *   - toda linha leva `metadata.historico_importado = 'true'`: com ela os gatilhos de `messages` não
 *     emitem `message.received` (que acordaria a IA), não reabrem conversa e não contam revisão;
 *   - a conversa vem de `fn_upsert_wa_conversation_importada`, que devolve a existente intocada ou
 *     cria `closed`, sem dono, fora do roteamento;
 *   - NUNCA passa por `ingestMetaInbound`/`ingestMetaEcho`, pela pausa da IA nem pelo carimbo da
 *     conversa (`last_inbound_at`, não lidas, prévia).
 *
 * Escopo de contato: `todos` (o mesmo do importador do WAHA com esse escopo). A empresa pediu o
 * histórico ao conectar, então a conversa de quem ainda não é contato cria a ficha. Duas guardas
 * vêm antes de criar: o número interno de avisos e o titular apagado a pedido (LGPD,
 * `fn_titular_apagado_a_pedido`) — falha fechada: na dúvida, o lote para e tenta de novo.
 *
 * Repetir é seguro: a mensagem já gravada é reconhecida pelo `external_id` (o mesmo `wamid` do
 * caminho ao vivo) e não entra de novo. Por isso o lote grande que estoura o prazo da rodada é só
 * retomado na rodada seguinte, sem contar como tentativa.
 *
 * Toda cadeia filtra `organization_id`: o lote chega com a organização do token do webhook.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { encontrarContatoPorTelefone } from "@/lib/channels/contato-por-telefone";
import { canonicalPhoneBR } from "@/lib/channels/phone-variants";
import { ehNumeroInternoDeAviso } from "@/lib/escalacao/numero-interno-de-aviso";
import { logger } from "@/lib/logger";
import { nomeDeArquivoLimpo } from "@/lib/messaging/media/nome-de-arquivo";

import {
  lerLoteDoHistorico,
  type MensagemDoHistorico,
  type MidiaDoHistorico,
  type MidiaQueChegou,
} from "./historico";

/** Corpo do balão da mídia que a Meta só manda depois (ou nunca, se tiver mais de 14 dias). */
export const ROTULO_DA_MIDIA_DO_HISTORICO = "[mídia do histórico]";

/** Linhas por insert e por consulta de `external_id`. */
const FATIA = 200;

export interface LoteCapturado {
  id: string;
  organization_id: string;
  channel_session_id: string;
  phone_number_id: string | null;
  payload: unknown;
}

export interface ContagemDoLote {
  conversas: number;
  gravadas: number;
  existentes: number;
  ignoradas: number;
  midiasAtualizadas: number;
  midiasInseridas: number;
  semTelefone: number;
}

export type ResultadoDoLote =
  | { estado: "processado"; tipo: "conversas" | "midias" | "vazio"; contagem: ContagemDoLote; progresso: number | null; fase: number | null }
  | { estado: "processado"; tipo: "recusado"; codigo: number; contagem: ContagemDoLote }
  | { estado: "processado"; tipo: "sem_conexao"; contagem: ContagemDoLote }
  /**
   * O prazo acabou no meio: a rodada seguinte retoma de `proximo` (índice da próxima conversa, ou
   * da próxima mídia, ainda não concluída). O que entrou antes não entra de novo.
   */
  | { estado: "incompleto"; contagem: ContagemDoLote; proximo: number };

type Admin = SupabaseClient;

function contagemZerada(): ContagemDoLote {
  return { conversas: 0, gravadas: 0, existentes: 0, ignoradas: 0, midiasAtualizadas: 0, midiasInseridas: 0, semTelefone: 0 };
}

function mensagemDeErro(err: unknown): string {
  if (err && typeof err === "object") {
    const e = err as { code?: string; message?: string };
    return `${e.code ?? ""} ${e.message ?? ""}`.trim() || "erro";
  }
  return "erro";
}

/**
 * A sessão em que o lote grava: a do token. Se o número do lote for de OUTRA conexão oficial da
 * mesma organização, vale a dela; número que não é de conexão nenhuma desta organização = `null`.
 */
async function sessaoDoLote(admin: Admin, lote: LoteCapturado): Promise<string | null> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select("id, meta_phone_number_id")
    .eq("organization_id", lote.organization_id)
    .eq("id", lote.channel_session_id)
    .maybeSingle();
  if (error) throw new Error(`sessao_do_lote: ${mensagemDeErro(error)}`);
  const sessao = data as { id: string; meta_phone_number_id: string | null } | null;
  if (!sessao) return null;
  if (!lote.phone_number_id || !sessao.meta_phone_number_id || sessao.meta_phone_number_id === lote.phone_number_id) {
    return sessao.id;
  }
  const { data: outra, error: erroDaOutra } = await admin
    .from("channel_sessions")
    .select("id")
    .eq("organization_id", lote.organization_id)
    .eq("meta_phone_number_id", lote.phone_number_id)
    .is("archived_at", null)
    .limit(1)
    .maybeSingle();
  if (erroDaOutra) throw new Error(`sessao_do_numero: ${mensagemDeErro(erroDaOutra)}`);
  return (outra as { id: string } | null)?.id ?? null;
}

/**
 * Contato e conversa do cliente `waId`, ou `null` quando a conversa fica de fora (número interno
 * de avisos, titular apagado a pedido). Lança quando não consegue perguntar: falha fechada.
 */
async function contatoEConversa(
  admin: Admin,
  orgId: string,
  sessionId: string,
  waId: string,
  ultimaEm: Date | null,
): Promise<{ contactId: string; conversationId: string } | null> {
  const telefone = `+${waId.replace(/\D/g, "")}`;
  if (await ehNumeroInternoDeAviso(admin, orgId, { kind: "phone", phone: telefone, lid: null })) return null;

  const { data: apagado, error: erroApagado } = await admin.rpc(
    "fn_titular_apagado_a_pedido" as never,
    { p_org: orgId, p_telefone: canonicalPhoneBR(telefone), p_lid: null } as never,
  );
  if (erroApagado) throw new Error(`fn_titular_apagado_a_pedido: ${mensagemDeErro(erroApagado)}`);
  if (typeof apagado !== "boolean") throw new Error("fn_titular_apagado_a_pedido: resposta sem booleano");
  if (apagado) return null;

  const existente = await encontrarContatoPorTelefone(admin, orgId, waId);
  const phone = existente?.phone_number ? canonicalPhoneBR(existente.phone_number) : canonicalPhoneBR(telefone);
  const { data: contactId, error: erroContato } = await admin.rpc(
    "fn_upsert_wa_contact" as never,
    { p_org: orgId, p_kind: "phone", p_phone: phone, p_lid: null, p_chat_id: waId, p_notify: null } as never,
  );
  if (erroContato) throw new Error(`fn_upsert_wa_contact: ${mensagemDeErro(erroContato)}`);
  if (!contactId) throw new Error("fn_upsert_wa_contact: sem id");

  const { data: conversationId, error: erroConversa } = await admin.rpc(
    "fn_upsert_wa_conversation_importada" as never,
    {
      p_org: orgId,
      p_contact: contactId as string,
      p_session: sessionId,
      p_last_message_at: ultimaEm ? ultimaEm.toISOString() : null,
    } as never,
  );
  if (erroConversa) throw new Error(`fn_upsert_wa_conversation_importada: ${mensagemDeErro(erroConversa)}`);
  if (!conversationId) throw new Error("fn_upsert_wa_conversation_importada: sem id");
  return { contactId: contactId as string, conversationId: conversationId as string };
}

function metadataDaMidia(midia: MidiaDoHistorico) {
  const nome = nomeDeArquivoLimpo(midia.filename);
  return {
    media_status: "pendente",
    meta_media_id: midia.id,
    voice: midia.voice,
    ...(nome ? { media_filename: nome } : {}),
  };
}

interface Linha {
  organization_id: string;
  conversation_id: string;
  channel_session_id: string;
  contact_id: string;
  direction: "inbound" | "outbound";
  status: "sent" | "delivered";
  sent_via: "external_device";
  type: string;
  body: string | null;
  external_id: string;
  media_url: string | null;
  media_mime: string | null;
  sent_at: string;
  metadata: Record<string, unknown>;
}

function linhaDaMensagem(
  m: Pick<MensagemDoHistorico, "externalId" | "direcao" | "tipo" | "texto" | "enviadaEm" | "midia"> & {
    aguardandoMidia?: boolean;
  },
  alvo: { orgId: string; sessionId: string; contactId: string; conversationId: string },
): Linha {
  return {
    organization_id: alvo.orgId,
    conversation_id: alvo.conversationId,
    channel_session_id: alvo.sessionId,
    contact_id: alvo.contactId,
    direction: m.direcao,
    status: m.direcao === "outbound" ? "sent" : "delivered",
    sent_via: "external_device",
    type: m.tipo,
    body: m.aguardandoMidia ? ROTULO_DA_MIDIA_DO_HISTORICO : m.texto,
    external_id: m.externalId,
    media_url: m.midia ? `meta-media:${m.midia.id}` : null,
    media_mime: m.midia?.mime ?? null,
    sent_at: m.enviadaEm.toISOString(),
    metadata: {
      historico_importado: "true",
      ...(m.direcao === "outbound" ? { from_business_app: true } : {}),
      ...(m.aguardandoMidia ? { media_status: "aguardando_meta" } : {}),
      ...(m.midia ? metadataDaMidia(m.midia) : {}),
    },
  };
}

/** Os `external_id` desta lista que já existem na organização. */
async function externalIdsExistentes(admin: Admin, orgId: string, ids: string[]): Promise<Set<string>> {
  const ja = new Set<string>();
  for (let i = 0; i < ids.length; i += FATIA) {
    const { data, error } = await admin
      .from("messages")
      .select("external_id")
      .eq("organization_id", orgId)
      .in("external_id", ids.slice(i, i + FATIA));
    if (error) throw new Error(`messages_consulta: ${mensagemDeErro(error)}`);
    for (const r of (data ?? []) as Array<{ external_id: string | null }>) if (r.external_id) ja.add(r.external_id);
  }
  return ja;
}

/**
 * Consulta antes e insere o resto em fatias. O unique `(organization_id, external_id)` não serve
 * para `on conflict` (é DEFERRABLE): um 23505 na fatia (corrida com o webhook ao vivo) recusa a
 * fatia inteira, e aí cada linha vai sozinha, com o 23505 contado como existente. Devolve as linhas
 * gravadas com o id, para a mídia pedir a persistência.
 */
async function gravarLinhas(
  admin: Admin,
  orgId: string,
  linhas: Linha[],
  conta: ContagemDoLote,
): Promise<Array<{ id: string; linha: Linha }>> {
  const ja = await externalIdsExistentes(admin, orgId, linhas.map((l) => l.external_id));
  const vistos = new Set<string>();
  const novas: Linha[] = [];
  for (const l of linhas) {
    if (ja.has(l.external_id) || vistos.has(l.external_id)) {
      conta.existentes += 1;
      continue;
    }
    vistos.add(l.external_id);
    novas.push(l);
  }

  const gravadas: Array<{ id: string; linha: Linha }> = [];
  for (let i = 0; i < novas.length; i += FATIA) {
    const fatia = novas.slice(i, i + FATIA);
    const { data, error } = await admin.from("messages").insert(fatia as never).select("id, external_id");
    if (!error) {
      conta.gravadas += fatia.length;
      const porId = new Map(((data ?? []) as Array<{ id: string; external_id: string }>).map((r) => [r.external_id, r.id]));
      for (const l of fatia) {
        const id = porId.get(l.external_id);
        if (id) gravadas.push({ id, linha: l });
      }
      continue;
    }
    if ((error as { code?: string }).code !== "23505") throw new Error(`messages_insert: ${mensagemDeErro(error)}`);
    for (const l of fatia) {
      const { data: uma, error: erroDaUma } = await admin
        .from("messages")
        .insert(l as never)
        .select("id")
        .maybeSingle();
      if (!erroDaUma) {
        conta.gravadas += 1;
        const id = (uma as { id: string } | null)?.id;
        if (id) gravadas.push({ id, linha: l });
      } else if ((erroDaUma as { code?: string }).code === "23505") conta.existentes += 1;
      else throw new Error(`messages_insert: ${mensagemDeErro(erroDaUma)}`);
    }
  }
  return gravadas;
}

/** Pede ao worker que guarde a mídia no storage (mesmo evento do eco ao vivo). Falha só vai ao log. */
async function pedirPersistencia(admin: Admin, orgId: string, messageId: string, conversationId: string) {
  const { error } = await admin.rpc("emit_event" as never, {
    p_event_type: "media.persist_requested",
    p_entity_kind: "message",
    p_entity_id: messageId,
    p_payload: { message_id: messageId, conversation_id: conversationId },
    p_metadata: { source: "meta_historico_do_app" },
    p_organization_id: orgId,
  } as never);
  if (error) {
    logger.warn("[meta.historico] emit media.persist_requested falhou", {
      organization_id: orgId,
      erro: mensagemDeErro(error),
    });
  }
}

async function importarMidias(
  admin: Admin,
  orgId: string,
  sessionId: string,
  mensagens: MidiaQueChegou[],
  conta: ContagemDoLote,
  prazo: number,
  inicio: number,
): Promise<number | null> {
  for (let i = inicio; i < mensagens.length; i += 1) {
    const m = mensagens[i]!;
    if (Date.now() > prazo) return i;
    const { data, error } = await admin
      .from("messages")
      .select("id, conversation_id, metadata")
      .eq("organization_id", orgId)
      .eq("external_id", m.externalId)
      .maybeSingle();
    if (error) throw new Error(`messages_consulta: ${mensagemDeErro(error)}`);
    const existente = data as { id: string; conversation_id: string; metadata: Record<string, unknown> | null } | null;

    if (existente) {
      const meta = existente.metadata ?? {};
      // Só o marcador que esta importação gravou é completado; o resto (ao vivo, já completo) fica.
      if (meta.historico_importado !== "true" || meta.media_status !== "aguardando_meta" || !m.midia) {
        conta.existentes += 1;
        continue;
      }
      const { error: erroDoUpdate } = await admin
        .from("messages")
        .update({
          type: m.tipo,
          body: m.texto,
          media_url: `meta-media:${m.midia.id}`,
          media_mime: m.midia.mime,
          metadata: { ...meta, ...metadataDaMidia(m.midia) },
        } as never)
        .eq("organization_id", orgId)
        .eq("id", existente.id);
      if (erroDoUpdate) throw new Error(`messages_update_midia: ${mensagemDeErro(erroDoUpdate)}`);
      conta.midiasAtualizadas += 1;
      await pedirPersistencia(admin, orgId, existente.id, existente.conversation_id);
      continue;
    }

    const alvo = await contatoEConversa(admin, orgId, sessionId, m.waId, m.enviadaEm);
    if (!alvo) {
      conta.ignoradas += 1;
      continue;
    }
    const gravadas = await gravarLinhas(
      admin,
      orgId,
      [linhaDaMensagem(m, { orgId, sessionId, ...alvo })],
      conta,
    );
    for (const g of gravadas) {
      conta.midiasInseridas += 1;
      if (g.linha.media_url) await pedirPersistencia(admin, orgId, g.id, alvo.conversationId);
    }
  }
  return null;
}

/**
 * Processa UM lote. `prazo` é o epoch (ms) em que a rodada precisa parar: lote grande devolve
 * `incompleto` com o índice de onde retomar, e `inicio` é esse índice na rodada seguinte (as
 * conversas antes dele já foram concluídas e não são relidas). Lança quando não consegue ler ou
 * gravar (quem chama conta a tentativa e guarda o erro).
 */
export async function processarLoteDoHistorico(
  admin: Admin,
  lote: LoteCapturado,
  opcoes: { prazo: number; inicio?: number },
): Promise<ResultadoDoLote> {
  const inicio = Math.max(0, Math.floor(opcoes.inicio ?? 0));
  const conta = contagemZerada();
  const lido = lerLoteDoHistorico(lote.payload);
  if (lido.tipo === "recusado") return { estado: "processado", tipo: "recusado", codigo: lido.codigo, contagem: conta };
  if (lido.tipo === "vazio") return { estado: "processado", tipo: "vazio", contagem: conta, progresso: null, fase: null };

  const orgId = lote.organization_id;
  const sessionId = await sessaoDoLote(admin, lote);
  if (!sessionId) return { estado: "processado", tipo: "sem_conexao", contagem: conta };

  if (lido.tipo === "midias") {
    const parou = await importarMidias(admin, orgId, sessionId, lido.mensagens, conta, opcoes.prazo, inicio);
    if (parou !== null) return { estado: "incompleto", contagem: conta, proximo: parou };
    return { estado: "processado", tipo: "midias", contagem: conta, progresso: null, fase: null };
  }

  conta.semTelefone = lido.semTelefone;
  for (let i = inicio; i < lido.conversas.length; i += 1) {
    const c = lido.conversas[i]!;
    if (Date.now() > opcoes.prazo) return { estado: "incompleto", contagem: conta, proximo: i };
    const ultima = c.mensagens.reduce<Date | null>((a, m) => (a && a > m.enviadaEm ? a : m.enviadaEm), null);
    const alvo = await contatoEConversa(admin, orgId, sessionId, c.waId, ultima);
    if (!alvo) {
      conta.ignoradas += c.mensagens.length;
      continue;
    }
    const linhas = c.mensagens.map((m) => linhaDaMensagem(m, { orgId, sessionId, ...alvo }));
    const gravadas = await gravarLinhas(admin, orgId, linhas, conta);
    for (const g of gravadas) {
      if (g.linha.media_url) await pedirPersistencia(admin, orgId, g.id, alvo.conversationId);
    }
    conta.conversas += 1;
  }
  return { estado: "processado", tipo: "conversas", contagem: conta, progresso: lido.progresso, fase: lido.fase };
}

/** Um lote por organização, o mais antigo de cada, na ordem de chegada. */
export function umPorOrganizacao<T extends { organization_id: string }>(fila: T[], teto: number): T[] {
  const vistas = new Set<string>();
  const escolhidos: T[] = [];
  for (const l of fila) {
    if (vistas.has(l.organization_id)) continue;
    vistas.add(l.organization_id);
    escolhidos.push(l);
    if (escolhidos.length >= teto) break;
  }
  return escolhidos;
}
