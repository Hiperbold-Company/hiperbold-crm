/**
 * A mensagem que entra pelo REPROCESSAMENTO, e não pela entrega ao vivo.
 *
 * Decisão do dono do produto (21/12/2026): a IA só responde mensagem reprocessada com até
 * 10 minutos. Mais velha que isso, ela entra na conversa e abre um aviso na Central, sem
 * resposta automática: responder horas depois chega a quem já foi atendido por outro lado.
 */
export const IDADE_MAXIMA_PARA_A_IA_MS = 10 * 60 * 1000;

/** Presente = quem chama é o cron. `recebidaEm`: quando o provedor entregou, para mensagem sem hora própria. */
export interface Reprocessamento {
  recebidaEm: string;
}

export function velhaDemaisParaAIa(enviadaEm: string | null | undefined, agora: number = Date.now()): boolean {
  const quando = enviadaEm ? Date.parse(enviadaEm) : Number.NaN;
  return Number.isFinite(quando) && agora - quando > IDADE_MAXIMA_PARA_A_IA_MS;
}

/** A entrada ao vivo nunca é tardia, por mais velha que seja a hora dela. */
export function ehEntradaTardia(
  reprocessamento: Reprocessamento | undefined,
  enviadaEm: string | null | undefined,
  agora: number = Date.now(),
): boolean {
  if (!reprocessamento) return false;
  return velhaDemaisParaAIa(enviadaEm ?? reprocessamento.recebidaEm, agora);
}

/**
 * O que a linha tardia leva no `metadata`. É a mesma marca do histórico importado: com ela
 * os gatilhos de `messages` não emitem `message.received`, e nenhuma automação, fluxo ou IA
 * responde sozinha.
 */
export const METADATA_DA_ENTRADA_TARDIA = { historico_importado: "true", entrada_tardia: true } as const;
