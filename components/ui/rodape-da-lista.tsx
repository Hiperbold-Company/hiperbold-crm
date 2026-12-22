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

/**
 * O mesmo rodapé para lista paginada no SERVIDOR (`?page=&limit=` com
 * `meta.total`). Mesma regra: some quando tudo cabe na menor página.
 */
export function RodapeDaListaDoServidor({
  pagina,
  tamanho,
  total,
  carregando,
  onPagina,
  onTamanho,
  className,
}: {
  pagina: number;
  tamanho: number;
  total: number;
  carregando?: boolean;
  onPagina: (pagina: number) => void;
  onTamanho: (tamanho: number) => void;
  className?: string;
}) {
  if (total <= TAMANHOS_DA_LISTA[0]) return null;
  return (
    <PaginacaoNumerada
      pagina={pagina}
      totalDePaginas={Math.max(1, Math.ceil(total / tamanho))}
      total={total}
      tamanho={tamanho}
      tamanhos={TAMANHOS_DA_LISTA}
      onPagina={onPagina}
      onTamanho={onTamanho}
      carregando={carregando}
      className={className}
    />
  );
}
