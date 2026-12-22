"use client";

import { useMemo, useState } from "react";

/** Tamanhos oferecidos pelo rodapé das listas; o primeiro é o padrão. */
export const TAMANHOS_DA_LISTA = [20, 50, 100] as const;

/**
 * Corta, no cliente, uma lista que já chegou inteira (equipe, convites,
 * atendentes, tokens) na página pedida. A página é sempre presa ao intervalo
 * válido: se a lista encolhe (alguém foi removido na última página), a tela
 * cai na última que existe em vez de mostrar uma página vazia.
 */
export function usePaginaLocal<T>(lista: readonly T[], tamanhoInicial: number = TAMANHOS_DA_LISTA[0]) {
  const [paginaPedida, setPagina] = useState(1);
  const [tamanho, setTamanhoBruto] = useState(tamanhoInicial);
  const total = lista.length;
  const totalDePaginas = Math.max(1, Math.ceil(total / tamanho));
  const pagina = Math.min(Math.max(1, paginaPedida), totalDePaginas);
  const visiveis = useMemo(
    () => lista.slice((pagina - 1) * tamanho, pagina * tamanho),
    [lista, pagina, tamanho],
  );
  return {
    pagina,
    totalDePaginas,
    total,
    tamanho,
    visiveis,
    /** O rodapé só aparece quando há mais itens do que cabem na menor página. */
    mostrarRodape: total > TAMANHOS_DA_LISTA[0],
    setPagina,
    setTamanho: (n: number) => {
      setTamanhoBruto(n);
      setPagina(1);
    },
  };
}
