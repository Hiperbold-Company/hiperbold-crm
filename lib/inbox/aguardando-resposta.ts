/**
 * "AGUARDANDO RESPOSTA" — A ÚLTIMA MENSAGEM É DO CLIENTE, num lugar só.
 *
 * A régua é a da coluna gerada `conversations.awaiting_reply` (migration 1027):
 * `last_inbound_at` existe e é ESTRITAMENTE posterior a `last_outbound_at` (ou
 * não há mensagem nossa). Empate não é espera. É a mesma régua dos cartões
 * "Aguardando resposta" de Início e Métricas (`cliente_esperando` no banco).
 * Qualquer mensagem nossa — pessoa, IA, o próprio celular — move
 * `last_outbound_at` e tira a conversa do filtro.
 *
 * Grupos ficam de fora: conversa de grupo não "espera resposta" de ninguém.
 *
 * Três lugares aplicam a régua, e os três leem DAQUI: a lista
 * (`app/api/v1/conversations/_handler.ts`), a contagem das abas
 * (`counts/route.ts`) e o julgamento do evento em tempo real
 * (`lib/inbox/atualizacao-da-lista.ts`). No banco a régua é a coluna; no
 * evento, os dois carimbos — não dá para garantir que o evento do Realtime
 * traga a coluna gerada, e os carimbos já viajam na linha.
 */

/** Os predicados de igualdade que a consulta aplica, como pares coluna/valor. */
export const PREDICADOS_AGUARDANDO_RESPOSTA = [
  ["awaiting_reply", true],
  ["is_group", false],
] as const;

/** Aplica o filtro a uma consulta do PostgREST que já carrega `organization_id`. */
export function aplicarAguardandoResposta<C extends { eq: (coluna: string, valor: boolean) => C }>(
  consulta: C,
): C {
  let q = consulta;
  for (const [coluna, valor] of PREDICADOS_AGUARDANDO_RESPOSTA) q = q.eq(coluna, valor);
  return q;
}

function instante(valor: unknown): number | null {
  if (typeof valor !== "string" && !(valor instanceof Date)) return null;
  const ms = new Date(valor).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/** A conversa está aguardando resposta? Mesma régua da coluna, mais o corte de grupo. */
export function aguardaResposta(conversa: {
  last_inbound_at?: unknown;
  last_outbound_at?: unknown;
  is_group?: unknown;
}): boolean {
  if (conversa.is_group === true) return false;
  const entrada = instante(conversa.last_inbound_at);
  if (entrada === null) return false;
  const saida = instante(conversa.last_outbound_at);
  return saida === null || entrada > saida;
}
