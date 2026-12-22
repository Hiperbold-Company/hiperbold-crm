/**
 * A MARCA DA DEVOLUÇÃO AO AUTOMÁTICO (`conversations.metadata.ia_retomada`).
 *
 * Porte parcial do oficial (f35a2c790f): aqui só a marca — gravada por
 * `devolverAtendimentoAoAgente` (`lib/escalacao/retomada.ts`) na MESMA escrita da
 * devolução — e o leitor. O consumidor do oficial no routing-worker (segurar a
 * distribuição automática) não foi portado.
 *
 * Quem lê hoje: `lib/agent-engine/agent/interlocutor-automatico.ts`, que usa o
 * instante como PISO da amostra — "Devolver ao automático" é uma pessoa dizendo
 * que o que estava ali não era robô, e as mensagens de antes não podem silenciar
 * a conversa de novo.
 */

/** A chave em `conversations.metadata`. */
export const CHAVE_DA_RETOMADA_DA_IA = "ia_retomada";

export type QuemDevolveu = "pessoa" | "automatica";

export interface MarcaDeRetomada {
  /** Instante ISO da devolução. */
  em: string;
  por: QuemDevolveu;
}

/** A marca que a devolução grava. */
export function marcaDeRetomada(por: QuemDevolveu, agora: Date): MarcaDeRetomada {
  return { em: agora.toISOString(), por };
}

/**
 * A pessoa devolveu uma conversa que JÁ estava com a IA. `em` fica como estava, porque é ele
 * que tira a vez do turno em andamento (`requireCurrentAutonomousTurn`); o instante de agora
 * vai em `confirmada_em`.
 */
export function marcaConfirmada(anterior: unknown, por: QuemDevolveu, agora: Date): Record<string, unknown> {
  const base = anterior && typeof anterior === "object" && !Array.isArray(anterior) ? anterior : { por };
  return { ...base, confirmada_em: agora.toISOString() };
}

/**
 * Lê a marca sem confiar na forma do `metadata` (jsonb livre). `em` é a última vez que
 * alguém devolveu: a devolução ou a confirmação, a mais nova.
 */
export function lerMarcaDeRetomada(metadata: unknown): MarcaDeRetomada | null {
  if (!metadata || typeof metadata !== "object") return null;
  const bruta = (metadata as Record<string, unknown>)[CHAVE_DA_RETOMADA_DA_IA];
  if (!bruta || typeof bruta !== "object") return null;
  const { em: devolvida, confirmada_em, por } = bruta as Record<string, unknown>;
  const em = [devolvida, confirmada_em]
    .filter((i): i is string => typeof i === "string" && Number.isFinite(Date.parse(i)))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  if (em === undefined) return null;
  if (por !== "pessoa" && por !== "automatica") return null;
  return { em, por };
}
