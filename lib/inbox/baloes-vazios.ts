/**
 * A LINHA DE TEXTO SEM CORPO NÃO VIRA BALÃO.
 *
 * O histórico importado trouxe linhas `type === "text"` com `body` vazio: o
 * balão existia só para mostrar a hora.
 *
 * Filtra-se na montagem, e não com `return null` dentro do balão, porque o fio
 * acha a mensagem pelo `data-message-id`: a linha citada ou reagida tem de
 * continuar no DOM. Usado pelo fio do Inbox e pelo Inbox do Admin.
 */
import type { Message } from "@/lib/types/messaging";
import { lerAnuncioDaMensagem } from "@/lib/leads/atribuicao-de-anuncio";
import { localizacaoDaMensagem } from "@/lib/messaging/localizacao";
import { opcoesNativasDaMensagem } from "@/lib/channels/opcoes-numeradas";

/**
 * O balão não tem NADA para mostrar além da hora.
 *
 * Cada guarda de baixo preserva o que É conteúdo e por isso continua existindo:
 * citação (`reply_to_message_id`), apagada pelo autor (o aviso "apagada"),
 * oculta no CRM (o aviso "ocultada"), parada sem conexão (o selo do motivo),
 * falha (o motivo da falha), anúncio e localização (cartões próprios).
 */
export function balaoVazio(m: Message): boolean {
  if (m.type !== "text") return false;
  if (m.body?.trim()) return false;
  if (m.media_url || m.media_storage_path) return false;
  // Anúncio só é lido na entrada — o mesmo recorte do balão.
  if (m.direction !== "outbound" && lerAnuncioDaMensagem(m.metadata?.anuncio)) return false;
  if (localizacaoDaMensagem(m)) return false;
  if (opcoesNativasDaMensagem(m.metadata)) return false;
  if (m.reply_to_message_id) return false;
  if (m.revoked_at) return false;
  if (m.metadata?.crm_hidden_at) return false;
  // Otimista em fila não tem motivo carimbado: o selo dele é outro estado.
  const paradaSemConexao =
    m.status === "queued" && Boolean(m.metadata?.queued_reason) && !m.metadata?._optimistic;
  if (paradaSemConexao) return false;
  if (m.status === "failed") return false;
  return true;
}

/** As mensagens que ainda viram balão. */
export function semBaloesVazios(messages: readonly Message[]): Message[] {
  /** Quem é apontado por alguém: citação (`reply_to_message_id`) ou reação. */
  const apontadas = new Set<string>();
  for (const m of messages) {
    if (m.reply_to_message_id) apontadas.add(m.reply_to_message_id);
  }
  return messages.filter((m) => !balaoVazio(m) || apontadas.has(m.id));
}
