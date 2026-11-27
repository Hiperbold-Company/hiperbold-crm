"use client";
/**
 * PEÇAS COMUNS DAS LISTAS DA PLATAFORMA COM O REDESIGN LIGADO (onda 7, E).
 *
 * Só são montadas com a chave ligada: o avatar de iniciais e o selo de estado
 * do protótipo v49 (plat-empresas, plat-usuarios, plat-incidentes, plat-admins).
 */
import { useCallback, useRef, type ReactNode } from "react";

import { iniciaisDoNome } from "@/lib/ui/iniciais";

export type TomDoSelo = "sucesso" | "alerta" | "erro" | "neutro" | "info";

const CLASSE_DO_TOM: Record<TomDoSelo, string> = {
  sucesso: "bg-success-bg text-success-fg",
  alerta: "bg-warning-bg text-warning-fg",
  erro: "bg-error-bg text-error-fg",
  info: "bg-info-bg text-info-fg",
  neutro: "bg-[var(--color-surface-elevated)] text-[var(--color-text-muted)]",
};

/** Selo arredondado com bolinha, como o "Ativa" / "Pagamento atrasado" do protótipo. */
export function SeloDeEstado({ tom, children }: { tom: TomDoSelo; children: ReactNode }) {
  return (
    <span
      data-rd-plataforma="selo"
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${CLASSE_DO_TOM[tom]}`}
    >
      <span aria-hidden className="inline-block h-1.5 w-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}

/** Avatar de iniciais + nome (e uma linha de apoio opcional), na 1ª coluna. */
export function NomeComAvatar({ nome, apoio }: { nome: string; apoio?: string | null }) {
  const iniciais = iniciaisDoNome(nome);
  return (
    <span data-rd-plataforma="nome">
      <span aria-hidden data-rd-plataforma="avatar">
        {iniciais ?? "?"}
      </span>
      <span className="flex min-w-0 flex-col">
        <span>{nome}</span>
        {apoio ? <span className="text-xs font-normal text-[var(--color-text-muted)]">{apoio}</span> : null}
      </span>
    </span>
  );
}

/** Busca no servidor com pausa de 300 ms (o mesmo tempo da tela de antes). */
export function useBuscaComPausa(aplicar: (texto: string) => void, ms = 300) {
  const ref = useRef<ReturnType<typeof setTimeout> | null>(null);
  return useCallback(
    (texto: string) => {
      if (ref.current) clearTimeout(ref.current);
      ref.current = setTimeout(() => aplicar(texto), ms);
    },
    [aplicar, ms],
  );
}
