"use client";
import { useEffect, useRef } from "react";

function focoEmCampoDeTexto(): boolean {
  const alvo = document.activeElement;
  if (!(alvo instanceof HTMLElement)) return false;
  return alvo.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(alvo.tagName);
}

/**
 * Ctrl+F / ⌘F abre a busca DENTRO da conversa, a mesma da lupa. O "localizar" do
 * navegador só alcança o que está pintado na tela.
 *
 * Quem está escrevendo num campo, ou com um diálogo aberto, continua com o
 * Ctrl+F do navegador: abrir a busca por baixo de um diálogo deixaria a pessoa
 * digitando num campo que ela não vê.
 */
export function useAtalhoDeBuscaNaConversa(ativo: boolean, abrir: () => void): void {
  const abrirAtual = useRef(abrir);
  useEffect(() => {
    abrirAtual.current = abrir;
  });
  useEffect(() => {
    if (!ativo) return;
    const aoTeclar = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "f") return;
      if (focoEmCampoDeTexto()) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault();
      abrirAtual.current();
    };
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [ativo]);
}
