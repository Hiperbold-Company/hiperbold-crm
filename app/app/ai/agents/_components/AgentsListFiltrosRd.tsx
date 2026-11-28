"use client";
import { MagnifyingGlass } from "@/lib/ui/icons";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";

export type FiltroRd = "todos" | "ligados" | "desligados" | "arquivados";

interface Props {
  query: string;
  onQueryChange: (q: string) => void;
  filtro: FiltroRd;
  onFiltro: (f: FiltroRd) => void;
  contagens: Record<FiltroRd, number>;
  visiveis: number;
}

/** Busca, chips de situação com contagem e "N agentes na lista" — a faixa do protótipo v49. */
export function AgentsListFiltrosRd({ query, onQueryChange, filtro, onFiltro, contagens, visiveis }: Props) {
  const t = useT();
  const chips: Array<[FiltroRd, string]> = [
    ["todos", t("Todos")],
    ["ligados", t("Ligados")],
    ["desligados", t("Desligados")],
    ["arquivados", t("Arquivados")],
  ];
  return (
    <div data-rd-ia="filtros-rd">
      <div data-rd-ia="busca" data-rd-lupa="campo">
        <MagnifyingGlass size={16} aria-hidden />
        <Input
          type="search"
          placeholder={t("Buscar agente pelo nome")}
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          aria-label={t("Buscar agente pelo nome")}
        />
      </div>
      <div role="group" aria-label={t("Situação")} data-rd-ia="chips">
        {chips.map(([id, rotulo]) => (
          <button key={id} type="button" aria-pressed={filtro === id} onClick={() => onFiltro(id)}>
            {rotulo} · {contagens[id]}
          </button>
        ))}
      </div>
      <span data-rd-ia="contador" aria-live="polite">
        {visiveis === 1 ? t("1 agente na lista") : t("{n} agentes na lista").replace("{n}", String(visiveis))}
      </span>
    </div>
  );
}
