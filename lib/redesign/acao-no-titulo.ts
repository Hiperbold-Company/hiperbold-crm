"use client";

import { useSyncExternalStore } from "react";

import { useRedesign } from "@/lib/redesign/contexto";

/**
 * A AÇÃO PRINCIPAL NA FAIXA DO TÍTULO, NA ORDEM DO TAB (onda 6).
 *
 * Na onda 4 o CSS do redesign sobe o botão de criar (Agentes, Automações,
 * Conhecimento) para a linha do título, sem mover elemento nenhum. O olho lê
 * título → botão → filtros, mas o Tab seguia o DOM: filtros → botão. Medido no
 * navegador em 26/11: em Agentes o foco ia da busca (y=153) ao botão (y=80);
 * em Conhecimento, do "Cadastrar chave" (y=253) ao "Adicionar material" (y=80).
 *
 * Este hook diz quando a tela deve pôr a ação ANTES no DOM: chave ligada e
 * largura em que o CSS a sobe (o mesmo `min-width` do bloco do CSS). Abaixo
 * disso a ação fica na barra, ao lado dos filtros, e a ordem de sempre bate com
 * a visual. Desligada, é sempre `false` e o DOM sai idêntico ao de antes.
 *
 * No servidor devolve `false`: o HTML do SSR é o de sempre, e a ordem só troca
 * depois de hidratar (o desenho não muda, porque o CSS posiciona pela grade).
 */
export type LarguraDaFaixa = 1024 | 1280;

function consulta(largura: LarguraDaFaixa): string {
  return `(min-width: ${largura}px)`;
}

function assinar(largura: LarguraDaFaixa) {
  return (aviso: () => void): (() => void) => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
    const mql = window.matchMedia(consulta(largura));
    mql.addEventListener("change", aviso);
    return () => mql.removeEventListener("change", aviso);
  };
}

function agora(largura: LarguraDaFaixa): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(consulta(largura)).matches;
}

const ASSINATURAS = { 1024: assinar(1024), 1280: assinar(1280) } as const;

export function useAcaoNoTitulo(largura: LarguraDaFaixa): boolean {
  const ligado = useRedesign();
  const larga = useSyncExternalStore(
    ASSINATURAS[largura],
    () => agora(largura),
    () => false,
  );
  return ligado && larga;
}

/** `[resto, acao]` na ordem certa da barra: a ação primeiro quando ela sobe ao título. */
export function ordenarBarra<T>(acaoPrimeiro: boolean, [resto, acao]: readonly [T, T]): T[] {
  return acaoPrimeiro ? [acao, resto] : [resto, acao];
}
