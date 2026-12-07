import { useRedesign } from "@/lib/redesign/contexto";

/**
 * AS PEÇAS DA TELA DE CAMPANHA QUE O REDESIGN PINTA.
 *
 * Com a chave ligada cada peça ganha `data-rd-campanha="<peça>"`, e o bloco
 * `/* redesign: campanha com imagem *\/` de `app/globals.css` (todo ele sob
 * `[data-redesign="ligado"]`) a desenha como o protótipo v49. Desligada, o valor é
 * `undefined` e o React não escreve atributo nenhum: DOM idêntico ao de antes.
 *
 * `aviso-teste` (AvisoDeModoDeTeste) é anterior a este helper e segue marcando à mão.
 *
 * Este arquivo NUNCA importa `lib/redesign/chave.ts` (server-only).
 */
export type PecaDaCampanha =
  /** "Por onde enviar": o radiogroup, cada cartão e suas partes. */
  | "tipo"
  | "tipo-cartao"
  | "tipo-icone"
  | "tipo-titulo"
  | "tipo-texto"
  | "tipo-rodape"
  | "tipo-travado"
  /** A caixa da imagem e os quatro estados. */
  | "imagem"
  | "imagem-vazia"
  | "imagem-carregando"
  | "imagem-erro"
  | "imagem-previa"
  | "imagem-miniatura"
  | "imagem-acoes"
  /** "de X a Y minutos". */
  | "intervalo"
  | "intervalo-campo"
  | "intervalo-ajuda"
  /** O assistente de "Nova campanha" em cinco passos (só com a chave ligada). */
  | "assistente"
  | "assistente-topo"
  | "passos"
  | "passo"
  | "assistente-corpo"
  | "passo-cabeca"
  | "assistente-rodape"
  | "publico-modo"
  | "publico-lista"
  | "publico-contagem"
  | "previa"
  | "previa-balao"
  | "previa-variavel"
  | "previa-hora"
  | "teste"
  | "quando"
  | "janela"
  | "previsao"
  | "resumo"
  | "resumo-linha";

export type MarcaDaCampanha = (peca: PecaDaCampanha) => PecaDaCampanha | undefined;

/** A regra pura, usável em página de servidor: ligada devolve a peça, desligada `undefined`. */
export function marcaDaCampanha(ligado: boolean): MarcaDaCampanha {
  return (peca) => (ligado ? peca : undefined);
}

export function useMarcaDaCampanha(): MarcaDaCampanha {
  return marcaDaCampanha(useRedesign());
}
