"use client";

import { useT } from "@/hooks/i18n/useT";

/**
 * A LEGENDA DAS CORES POR TIPO de agendamento (novo visual).
 *
 * Lista só os tipos ATIVOS que têm cor; sem nenhum, não desenha nada. O ponto
 * leva a borda forte do tema para ler no claro e no escuro, e o nome do tipo ao
 * lado é quem carrega o sentido — a cor é reforço. O fundo do compromisso segue
 * sendo a cor da pessoa; esta legenda explica só o ponto.
 */
export function LegendaDosTipos({
  tipos,
}: {
  tipos: ReadonlyArray<{ id: string; nome: string; cor?: string | null }>;
}) {
  const t = useT();
  const comCor = tipos.filter((tipo) => tipo.cor);
  if (comCor.length === 0) return null;
  return (
    <ul
      data-testid="legenda-dos-tipos"
      aria-label={t("Cores dos tipos de agendamento")}
      className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-muted"
    >
      {comCor.map((tipo) => (
        <li key={tipo.id} className="flex items-center gap-1.5" data-testid={`legenda-tipo-${tipo.id}`}>
          <span
            aria-hidden
            className="size-2.5 rounded-full border border-border-strong"
            style={{ backgroundColor: tipo.cor ?? undefined }}
          />
          {tipo.nome}
        </li>
      ))}
    </ul>
  );
}
