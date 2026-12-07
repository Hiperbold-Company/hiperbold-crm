import { useRedesign } from "@/lib/redesign/contexto";

/**
 * AS PEÇAS DA TELA DE PRODUTOS (CATÁLOGO) QUE O REDESIGN PINTA.
 *
 * Com a chave ligada cada peça ganha `data-rd-catalogo="<peça>"`, e o bloco
 * `/* redesign: feed do catálogo *\/` de `app/globals.css` (todo ele sob
 * `[data-redesign="ligado"]`) a desenha. Desligada, o valor é `undefined` e o
 * React não escreve atributo nenhum: DOM idêntico ao de antes.
 *
 * Este arquivo NUNCA importa `lib/redesign/chave.ts` (server-only).
 */
export type PecaDoCatalogo =
  /** O cartão "Catálogo por feed" (módulo opcional) e suas partes. */
  | "feed"
  | "feed-titulo"
  | "feed-selo"
  | "feed-texto"
  | "feed-dados"
  | "feed-endereco"
  | "feed-ultima"
  | "feed-contagens"
  | "feed-falha"
  | "feed-vazio"
  | "feed-acoes"
  | "feed-campo"
  | "feed-erro"
  | "feed-previa"
  | "feed-recusa";

export type MarcaDoCatalogo = (peca: PecaDoCatalogo) => PecaDoCatalogo | undefined;

/** A regra pura, usável em página de servidor: ligada devolve a peça, desligada `undefined`. */
export function marcaDoCatalogo(ligado: boolean): MarcaDoCatalogo {
  return (peca) => (ligado ? peca : undefined);
}

export function useMarcaDoCatalogo(): MarcaDoCatalogo {
  return marcaDoCatalogo(useRedesign());
}
