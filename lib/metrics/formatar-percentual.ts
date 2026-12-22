/**
 * Porcentagem das telas de Métricas, formatada pelo idioma da tela.
 *
 * Existe porque a tela misturava "54.8%" (montado à mão, ponto fixo) e "+44,2%"
 * (vírgula fixa em `"pt-BR"`): o separador decimal é do idioma, não do código.
 * Recebe a `tag` BCP-47 (de `useTagDeIdioma`) por parâmetro, como o `t`.
 */
export function formatarPercentual(
  valor: number,
  tag: string,
  opcoes: { casas?: number; casasFixas?: boolean; comSinal?: boolean } = {},
): string {
  const casas = opcoes.casas ?? 1;
  const n = new Intl.NumberFormat(tag, {
    maximumFractionDigits: casas,
    ...(opcoes.casasFixas ? { minimumFractionDigits: casas } : {}),
    ...(opcoes.comSinal ? { signDisplay: "exceptZero" as const } : {}),
  }).format(valor);
  return `${n}%`;
}
