"use client";
/**
 * CABEÇALHO DO PADRÃO DE LISTA DO V49 para telas que não são tabela (Decisões
 * rápidas, Evolução da IA): título e subtítulo à esquerda, números pequenos à
 * direita, e a barra de filtros (opcional) por baixo, tudo na mesma faixa.
 * Só é montado com o redesign ligado.
 */
import type { ReactNode } from "react";

import { useT } from "@/hooks/i18n/useT";

import type { ItemDeResumo } from "./ListaPadrao";

export function CabecalhoDeTela({
  rotulo,
  descricao,
  resumo = [],
  acoes,
  barra,
}: {
  rotulo: string;
  descricao?: string;
  resumo?: ItemDeResumo[];
  acoes?: ReactNode;
  barra?: ReactNode;
}) {
  const t = useT();
  return (
    <header
      data-rd-lista="cabecalho"
      className="flex flex-col gap-3.5 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-7 pb-3.5 pt-5"
    >
      <div className="flex flex-wrap items-start gap-3.5">
        <div className="min-w-60 flex-1">
          <h1 className="m-0 text-xl font-bold">{rotulo}</h1>
          {descricao ? <p className="m-0 mt-1 text-sm text-[var(--color-text-muted)]">{descricao}</p> : null}
        </div>
        {resumo.length > 0 ? (
          <ul aria-label={t("Resumo")} className="m-0 flex list-none gap-6 p-0" data-rd-lista="resumo-compacto">
            {resumo.map((r) => (
              <li key={r.rotulo} className="flex flex-col">
                <strong className="text-sm font-bold leading-tight tabular-nums">{r.valor}</strong>
                <span className="text-xs text-[var(--color-text-muted)]">{r.rotulo}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {acoes ? <div className="flex items-center gap-2">{acoes}</div> : null}
      </div>
      {barra ? <div className="flex flex-wrap items-end gap-3">{barra}</div> : null}
    </header>
  );
}
