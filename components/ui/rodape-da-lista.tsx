"use client";

import { PaginacaoNumerada } from "@/components/ui/paginacao-numerada";
import { TAMANHOS_DA_LISTA, type usePaginaLocal } from "@/lib/paginacao/pagina-local";

/**
 * O rodapé padrão de uma lista cortada no cliente: "Mostrando 1–20 de 57" e a
 * navegação. Some quando a lista cabe na menor página — numa equipe de 4
 * pessoas um navegador morto só ocupa espaço.
 */
export function RodapeDaLista({
  paginacao,
  className,
}: {
  paginacao: ReturnType<typeof usePaginaLocal<unknown>>;
  className?: string;
}) {
  if (!paginacao.mostrarRodape) return null;
  return (
    <PaginacaoNumerada
      pagina={paginacao.pagina}
      totalDePaginas={paginacao.totalDePaginas}
      total={paginacao.total}
      tamanho={paginacao.tamanho}
      tamanhos={TAMANHOS_DA_LISTA}
      onPagina={paginacao.setPagina}
      onTamanho={paginacao.setTamanho}
      className={className}
    />
  );
}
