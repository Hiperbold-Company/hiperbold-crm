/**
 * "Sem meta no mês" é a ausência de TODA meta: de vendas, de receita da
 * empresa e de receita por vendedor. Olhar só duas das três fazia a tela dizer
 * "Nenhuma meta cadastrada" com a meta de receita em 61%.
 */
export function semMetaNoMes(entrada: {
  metasDeVendas: readonly unknown[];
  metaReceita: unknown | null | undefined;
  metasReceitaVendedores: readonly unknown[];
}): boolean {
  return (
    entrada.metasDeVendas.length === 0 &&
    !entrada.metaReceita &&
    entrada.metasReceitaVendedores.length === 0
  );
}

/** Singular/plural de um rótulo; `1` usa o singular, o resto o plural. */
export function rotuloPorQuantidade(n: number, singular: string, plural: string): string {
  return n === 1 ? singular : plural;
}
