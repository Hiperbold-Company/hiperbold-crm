"use client";

import { useState, type ReactNode } from "react";

import { useT } from "@/hooks/i18n/useT";
import { ACTIVITY_LABELS } from "@/lib/leads/activity-vocabulary";
import type { RelatorioDeAtividades } from "@/lib/reports/atividades";
import { cn } from "@/lib/utils";

type Filtro = "todos" | "pessoas" | "agentes";

/** Mesmo tipo que a timeline grava quando o negócio muda de estágio. */
const TIPO_NEGOCIO_MOVIDO = "stage_changed";

function iniciais(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  const primeira = partes[0]?.[0] ?? "";
  const ultima = partes.length > 1 ? (partes[partes.length - 1]?.[0] ?? "") : "";
  return (primeira + ultima).toUpperCase();
}

/**
 * ATIVIDADES do redesign (onda 7): números do período, busca, chips
 * Todos/Pessoas/Agentes de IA e a tabela por ator do protótipo
 * (Atividades.dc.html). Só os dados que o relatório já traz: total e contagem
 * por ator saem de `atores`; "Negócios movidos" da contagem do tipo
 * `stage_changed`. Mensagens, tarefas, ligações e tempo de resposta por pessoa
 * não vêm da rota — ficam de fora em vez de inventados.
 */
export function AtividadesPorAtor({
  relatorio,
  extras,
}: {
  relatorio: RelatorioDeAtividades;
  /** Período, atendente e total do relatório: entram compactos na linha da busca. */
  extras?: ReactNode;
}) {
  const t = useT();
  const [busca, setBusca] = useState("");
  const [filtro, setFiltro] = useState<Filtro>("todos");

  const { atores, total, tipos, resumo } = relatorio;
  const movidos = tipos.find((x) => x.type === TIPO_NEGOCIO_MOVIDO)?.quantidade ?? 0;
  const nPessoas = atores.filter((a) => a.forma === "filled").length;
  const nAgentes = atores.filter((a) => a.forma === "ring").length;

  const termo = busca.trim().toLowerCase();
  const linhas = atores.filter((a) => {
    if (filtro === "pessoas" && a.forma !== "filled") return false;
    if (filtro === "agentes" && a.forma !== "ring") return false;
    return !termo || a.nome.toLowerCase().includes(termo);
  });

  const chips: { id: Filtro; nome: string; n: number }[] = [
    { id: "todos", nome: t("Todos"), n: atores.length },
    { id: "pessoas", nome: t("Pessoas"), n: nPessoas },
    { id: "agentes", nome: t("Agentes de IA"), n: nAgentes },
  ];

  function tipoDoAtor(forma: string): string {
    if (forma === "filled") return t("Pessoa");
    if (forma === "ring") return t("Agente de IA");
    return t("Automático");
  }

  return (
    <section data-rd-atividades="tabela" className="flex flex-col gap-4">
      <div className="flex gap-7" data-rd-atividades="resumo">
        <div className="flex flex-col">
          <strong className="rd-fs-13 font-bold leading-tight tabular-nums">{total}</strong>
          <span className="rd-fs-11 text-muted-foreground">{t("Acontecimentos")}</span>
        </div>
        <div className="flex flex-col">
          <strong className="rd-fs-13 font-bold leading-tight tabular-nums">{movidos}</strong>
          <span className="rd-fs-11 text-muted-foreground">{t("Negócios movidos")}</span>
        </div>
        <div className="flex flex-col" data-testid="kpi-pela-equipe">
          <strong className="rd-fs-13 font-bold leading-tight tabular-nums">{resumo.pessoas}</strong>
          <span className="rd-fs-11 text-muted-foreground">{t("Pela equipe")}</span>
        </div>
        <div className="flex flex-col" data-testid="kpi-pelos-agentes">
          <strong className="rd-fs-13 font-bold leading-tight tabular-nums">{resumo.agentes}</strong>
          <span className="rd-fs-11 text-muted-foreground">{t("Pelos agentes de IA")}</span>
        </div>
      </div>

      {tipos.length > 0 && (
        <ul
          aria-label={t("Por tipo de atividade")}
          data-rd-atividades="por-tipo"
          data-testid="contagem-por-tipo"
          className="flex flex-wrap gap-2"
        >
          {tipos.map((tp) => (
            <li
              key={tp.type}
              className="rd-fs-13 inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1 text-muted-foreground"
            >
              {/* Vocabulário aberto: tipo fora do catálogo mostra o código cru,
                  não o rótulo genérico — quem lê precisa saber QUAL é. */}
              {tp.type in ACTIVITY_LABELS ? tp.rotulo : tp.type}
              <strong className="font-semibold tabular-nums text-foreground">{tp.quantidade}</strong>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3.5">
        <input
          type="search"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          aria-label={t("Buscar por pessoa ou agente")}
          placeholder={t("Buscar por pessoa ou agente")}
          className="rd-fs-15 h-[38px] w-full max-w-xs rounded-lg border border-border-strong bg-surface px-3 text-foreground outline-hidden focus-visible:ring-3 focus-visible:ring-ring/40"
        />
        <div role="group" aria-label={t("Filtros")} className="flex flex-wrap gap-2">
          {chips.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={filtro === c.id}
              onClick={() => setFiltro(c.id)}
              className={cn(
                "rd-fs-13 inline-flex min-h-[30px] items-center gap-1.5 rounded-full border px-3 outline-hidden focus-visible:ring-3 focus-visible:ring-ring/40",
                filtro === c.id
                  ? "border-accent bg-accent-soft font-semibold text-accent"
                  : "border-border bg-surface text-muted-foreground hover:border-border-strong hover:text-foreground",
              )}
            >
              {c.nome}
              <span
                className={cn(
                  "rd-fs-11 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 font-semibold",
                  filtro === c.id
                    ? "bg-accent text-accent-foreground"
                    : "bg-surface-elevated text-muted-foreground",
                )}
              >
                {c.n}
              </span>
            </button>
          ))}
        </div>
        {extras}
        <span role="status" aria-live="polite" className="rd-fs-13 ml-auto text-muted-foreground">
          {linhas.length} {t("de")} {atores.length} {t("linhas")}
        </span>
      </div>

      {linhas.length === 0 ? (
        <div
          role="status"
          className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border-strong bg-surface px-6 py-14 text-center"
        >
          <p className="text-lg font-bold">{t("Nenhuma linha encontrada")}</p>
          <button
            type="button"
            onClick={() => {
              setBusca("");
              setFiltro("todos");
            }}
            className="rd-fs-15 mt-1 min-h-9 rounded-lg border border-border-strong px-3.5 font-semibold hover:bg-surface-elevated"
          >
            {t("Limpar busca e filtros")}
          </button>
        </div>
      ) : (
        <div
          role="table"
          aria-label={t("Atividades")}
          className="overflow-hidden rounded-xl border border-border bg-surface"
          data-testid="tabela-por-ator"
        >
          <div
            role="row"
            className="grid grid-cols-[1.8fr_120px_90px] items-center gap-3 border-b border-border bg-surface-elevated px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground"
          >
            <span role="columnheader">{t("Quem")}</span>
            <span role="columnheader" className="text-right">
              {t("Acontecimentos")}
            </span>
            <span role="columnheader" className="text-right">
              {t("Parcela")}
            </span>
          </div>
          {linhas.map((a) => (
            <div
              key={a.chave}
              role="row"
              className="rd-fs-15 grid min-h-[58px] grid-cols-[1.8fr_120px_90px] items-center gap-3 border-b border-border px-4 py-2.5 last:border-b-0 hover:bg-surface-elevated"
            >
              <span role="cell" className="flex min-w-0 items-center gap-2.5">
                <span
                  aria-hidden
                  className="rd-fs-11 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent font-bold text-accent-foreground"
                >
                  {iniciais(a.nome)}
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate font-semibold">{a.nome}</span>
                  <span className="rd-fs-11 truncate text-muted-foreground">
                    {tipoDoAtor(a.forma)}
                  </span>
                </span>
              </span>
              <span role="cell" className="text-right font-semibold tabular-nums">
                {a.quantidade}
              </span>
              <span role="cell" className="text-right font-semibold tabular-nums">
                {a.fatia}%
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
