"use client";

import { useEffect, useState } from "react";

/**
 * O texto do campo vazio sai da área útil REAL do campo: no celular os botões da
 * linha comem o espaço e a frase completa quebrava em duas linhas. A largura da
 * janela não serve, porque a coluna do inbox pode ser estreita numa tela larga.
 */

/** Mínimo, em px, para a frase comum ("Escreva uma mensagem…") caber numa linha. */
export const LARGURA_DA_FRASE_COMUM = 182;
/** A frase do agendamento é mais longa. */
export const LARGURA_DA_FRASE_AGENDADA = 250;
/** Mínimo para "Mensagem…". */
const LARGURA_DO_CURTO = 92;
/** Estimativa conservadora por caractere a 16px, usada só no corte. */
const LARGURA_POR_CARACTERE = 11;

function pxDoCss(valor: string): number {
  const numero = Number.parseFloat(valor);
  return Number.isFinite(numero) ? numero : 0;
}

/** `null` (servidor, primeira renderização ou campo sem largura) mostra o completo. */
export function rotuloDoPlaceholder(
  completo: string,
  curto: string,
  larguraUtil: number | null,
  minimoDoCompleto: number = LARGURA_DA_FRASE_COMUM,
): string {
  if (larguraUtil === null || larguraUtil <= 0 || larguraUtil >= minimoDoCompleto) return completo;
  if (larguraUtil >= LARGURA_DO_CURTO) return curto;
  const base = curto.endsWith("…") ? curto.slice(0, -1) : curto;
  const cabem = Math.floor(larguraUtil / LARGURA_POR_CARACTERE);
  return cabem <= 1 ? "…" : `${base.slice(0, cabem - 1)}…`;
}

/** A largura útil do campo, acompanhada pelo `ResizeObserver`. */
export function useLarguraUtilDoCampo(elemento: HTMLElement | null): number | null {
  const [larguraUtil, setLarguraUtil] = useState<number | null>(null);

  useEffect(() => {
    if (!elemento) return;
    const medir = () => {
      const estilo = window.getComputedStyle(elemento);
      const util = elemento.clientWidth - pxDoCss(estilo.paddingLeft) - pxDoCss(estilo.paddingRight);
      setLarguraUtil(util > 0 ? util : null);
    };
    medir();
    if (typeof ResizeObserver === "undefined") return;
    const observador = new ResizeObserver(medir);
    observador.observe(elemento);
    return () => observador.disconnect();
  }, [elemento]);

  return larguraUtil;
}
