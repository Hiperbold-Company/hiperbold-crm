/**
 * O comunicado de mudança da Política de Privacidade (faixa `AvisoPrivacidadeBanner`).
 * As datas são dias de calendário `AAAA-MM-DD`, nunca instantes: o fuso não troca o dia.
 */

/** 30 dias depois do início da vigência, quando a faixa some sozinha. */
function somarDias(dia: string, dias: number): string {
  const data = new Date(`${dia}T00:00:00Z`);
  data.setUTCDate(data.getUTCDate() + dias);
  return data.toISOString().slice(0, 10);
}

/** Dia em que a Política nova entra no ar. Mudou a data, mude também a da própria Política. */
const VIGENCIA = "2027-01-04";

export const COMUNICADO_DE_PRIVACIDADE = {
  id: "privacidade-google-agenda",
  vigencia: VIGENCIA,
  someEm: somarDias(VIGENCIA, 30),
} as const;

export type FaseDoComunicado = "antes" | "valendo" | "oculto";

/** A fase no dia de quem lê (partes locais do relógio). */
export function faseDoComunicado(agora: Date): FaseDoComunicado {
  const hoje = [agora.getFullYear(), agora.getMonth() + 1, agora.getDate()]
    .map((parte) => String(parte).padStart(2, "0"))
    .join("-");
  if (hoje >= COMUNICADO_DE_PRIVACIDADE.someEm) return "oculto";
  return hoje >= COMUNICADO_DE_PRIVACIDADE.vigencia ? "valendo" : "antes";
}

/** A dispensa vale por comunicado e por pessoa. */
export function chaveDaDispensa(userId: string): string {
  return `comunicado-dispensado:${COMUNICADO_DE_PRIVACIDADE.id}:${userId}`;
}
