"use client";
import { useSyncExternalStore } from "react";

const semAssinatura = () => () => {};

/** Teclado de Mac (⌘ no lugar de Ctrl). Falso no servidor e no primeiro render. */
export function useEhMac(): boolean {
  return useSyncExternalStore(
    semAssinatura,
    () => /Mac OS X|Macintosh/.test(navigator.userAgent),
    () => false,
  );
}
