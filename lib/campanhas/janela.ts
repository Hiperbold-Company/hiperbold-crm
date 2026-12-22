/**
 * A janela diária da campanha só existe inteira. Com uma ponta só, a rodada
 * (`ritmo.ts`) ignora a janela e envia na hora, por isso tela e rotas recusam.
 */
export const MENSAGEM_DA_MEIA_JANELA = "Preencha as duas horas ou deixe ambas em branco.";
export const MENSAGEM_DA_JANELA_INVALIDA = "A janela precisa terminar depois de começar.";

type Hora = number | string | null | undefined;

const vazia = (h: Hora) => h === null || h === undefined || h === "";

/** A frase do problema do par, ou `null` quando as duas estão vazias ou em ordem. */
export function erroDaJanela(inicio: Hora, fim: Hora): string | null {
  if (vazia(inicio) && vazia(fim)) return null;
  if (vazia(inicio) || vazia(fim)) return MENSAGEM_DA_MEIA_JANELA;
  return Number(fim) <= Number(inicio) ? MENSAGEM_DA_JANELA_INVALIDA : null;
}
