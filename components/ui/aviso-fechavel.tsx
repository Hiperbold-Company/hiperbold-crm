"use client";

import { useCallback, useSyncExternalStore } from "react";

import { useT } from "@/hooks/i18n/useT";
import { X } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

/**
 * Fechar uma faixa de aviso pelo resto da sessão do navegador (a aba).
 *
 * Guarda a VERSÃO do que foi fechado, e não um "fechou": quando o aviso muda, a faixa volta.
 * `sessionStorage`, e não `localStorage`: aviso não some para sempre. Storage bloqueado ou servidor:
 * a faixa aparece, porque o aviso vale mais que a preferência.
 */
const PREFIXO = "aviso-fechado:";
const ouvintes = new Set<() => void>();

function assinar(ouvinte: () => void): () => void {
  ouvintes.add(ouvinte);
  return () => ouvintes.delete(ouvinte);
}

function ler(chave: string): string | null {
  try {
    return window.sessionStorage.getItem(PREFIXO + chave);
  } catch {
    return null;
  }
}

/** `chave` identifica a faixa (inclua a empresa quando o aviso for dela); `versao`, o conteúdo de agora. */
export function useAvisoFechavel(chave: string, versao: string): { fechado: boolean; fechar: () => void } {
  const fechada = useSyncExternalStore(
    assinar,
    () => ler(chave),
    () => null,
  );
  const fechar = useCallback(() => {
    try {
      window.sessionStorage.setItem(PREFIXO + chave, versao);
    } catch {
      return;
    }
    for (const ouvinte of ouvintes) ouvinte();
  }, [chave, versao]);
  return { fechado: fechada === versao, fechar };
}

/** O problema acabou: esquece o que foi fechado, para a faixa voltar se ele se repetir na mesma sessão. */
export function esquecerAvisoFechado(chave: string): void {
  try {
    if (window.sessionStorage.getItem(PREFIXO + chave) === null) return;
    window.sessionStorage.removeItem(PREFIXO + chave);
  } catch {
    return;
  }
  for (const ouvinte of ouvintes) ouvinte();
}

export function BotaoFecharAviso({ aoFechar, className }: { aoFechar: () => void; className?: string }) {
  const t = useT();
  return (
    <button
      type="button"
      onClick={aoFechar}
      aria-label={t("Fechar aviso")}
      title={t("Fechar aviso")}
      className={cn(
        "inline-flex size-7 shrink-0 items-center justify-center rounded-md opacity-75 transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:outline-hidden",
        className,
      )}
    >
      {/* A faixa do visual novo pinta todo `svg` de destaque; o X segue a cor do texto. */}
      <X size={16} aria-hidden style={{ color: "inherit" }} />
    </button>
  );
}
