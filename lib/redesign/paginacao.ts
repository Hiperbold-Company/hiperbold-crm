import { useRedesign } from "@/lib/redesign/contexto";

/**
 * AS PEÇAS DO RODAPÉ DAS LISTAS QUE O REDESIGN PINTA.
 *
 * O rodapé é um só (`components/ui/paginacao-numerada.tsx`, "Mostrando x–y de
 * N" + navegação) e aparece igual em todas as listas. Com a chave ligada cada
 * peça ganha `data-rd-paginacao="<peça>"`, e o bloco
 * `/* redesign: paginacao *\/` de `app/globals.css` (todo ele sob
 * `[data-redesign="ligado"]`) a desenha. Desligada, o valor é `undefined` e o
 * React não escreve atributo nenhum: DOM idêntico ao de antes.
 */
export type PecaDaPaginacao = "rodape" | "resumo" | "navegacao" | "pagina" | "pagina-atual";

export type MarcaDaPaginacao = (peca: PecaDaPaginacao) => PecaDaPaginacao | undefined;

export function marcaDaPaginacao(ligado: boolean): MarcaDaPaginacao {
  return (peca) => (ligado ? peca : undefined);
}

export function useMarcaDaPaginacao(): MarcaDaPaginacao {
  return marcaDaPaginacao(useRedesign());
}
