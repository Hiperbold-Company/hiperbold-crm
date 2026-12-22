/**
 * A janela diária da campanha só existe inteira. Com uma ponta só, a rodada
 * (`ritmo.ts`) ignora a janela e envia na hora, por isso tela e rotas recusam.
 */
export const MENSAGEM_DA_MEIA_JANELA = "Preencha as duas horas ou deixe ambas em branco.";
export const MENSAGEM_DA_JANELA_INVALIDA = "A janela precisa terminar depois de começar.";

type Hora = number | string | null | undefined;

const vazia = (h: Hora) => h === null || h === undefined || h === "";

/** O problema do par. */
export type ErroDaJanela = "meia" | "invertida";

/** A frase de cada problema: a tela e a rota traduzem por esta tabela. */
export const FRASE_DA_JANELA: Record<ErroDaJanela, string> = {
  meia: MENSAGEM_DA_MEIA_JANELA,
  invertida: MENSAGEM_DA_JANELA_INVALIDA,
};

/** O problema do par, ou `null` quando as duas estão vazias ou em ordem. */
export function erroDaJanela(inicio: Hora, fim: Hora): ErroDaJanela | null {
  if (vazia(inicio) && vazia(fim)) return null;
  if (vazia(inicio) || vazia(fim)) return "meia";
  return Number(fim) <= Number(inicio) ? "invertida" : null;
}
