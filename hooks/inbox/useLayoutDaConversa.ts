"use client";

import { useLayoutEffect, useState, useSyncExternalStore } from "react";

const ESTREITA = "(max-width: 767px)";
const TOQUE = "(pointer: coarse)";
/** Menor lado da tela a partir do qual o aparelho é tablet, não telefone. */
const LADO_DE_TABLET = 600;

function assinar(aviso: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const mql = window.matchMedia(ESTREITA);
  mql.addEventListener("change", aviso);
  window.addEventListener("resize", aviso);
  return () => {
    mql.removeEventListener("change", aviso);
    window.removeEventListener("resize", aviso);
  };
}

/**
 * Coluna de celular: abaixo do `md`, OU um telefone deitado. O telefone passa dos
 * 768px ao girar, e trocar de layout ali jogaria fora o que está em curso; e com
 * ~390px de altura a linha única é justamente a que deixa ver as mensagens.
 *
 * O lado menor é o da TELA, não o da janela: o teclado aberto encolhe a janela e
 * um tablet digitando não pode virar telefone.
 */
function agora(): boolean {
  if (typeof window.matchMedia !== "function") return false;
  if (window.matchMedia(ESTREITA).matches) return true;
  const lado = Math.min(window.screen.width, window.screen.height);
  return lado > 0 && lado < LADO_DE_TABLET && window.matchMedia(TOQUE).matches;
}

/** Diálogo, folha, menu ou calendário na tela: mora dentro da árvore que trocaria. */
const ABERTO = ':is([role="dialog"],[role="alertdialog"],[role="menu"])[data-state="open"]';

/**
 * Verdadeiro quando a conversa usa o desenho de celular (cabeçalho e campo de uma
 * linha). No servidor devolve `false`; o celular troca depois de hidratar.
 *
 * A TROCA ESPERA. Os dois desenhos são árvores diferentes, e trocar no meio de um
 * gesto desmonta o que ele abriu. Com `ocupado` (gravação, seletor de arquivo) ou
 * um diálogo aberto, o desenho atual fica até aquilo terminar.
 */
export function useLayoutDaConversa(ocupado = false): boolean {
  const deCelular = useSyncExternalStore(assinar, agora, () => false);
  const [atual, setAtual] = useState(deCelular);

  useLayoutEffect(() => {
    if (atual === deCelular || ocupado) return;
    const trocar = () => {
      if (document.querySelector(ABERTO)) return false;
      setAtual(deCelular);
      return true;
    };
    if (trocar()) return;
    const espera = new MutationObserver(() => {
      if (trocar()) espera.disconnect();
    });
    espera.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-state"],
    });
    return () => espera.disconnect();
  }, [atual, deCelular, ocupado]);

  return atual;
}
