"use client";
/**
 * A LISTA DE TAREFAS DO V49 (redesign ligado) — grupos Atrasadas / Hoje /
 * Próximas / Concluídas com contagem, uma linha-cartão por tarefa: marca
 * redonda, título, negócio, prioridade, prazo e o responsável em iniciais.
 *
 * Só é montada com a chave ligada; desligada, a tela segue com `ListaDeTarefas`.
 * Clicar na linha abre a edição (como no protótipo); o título é o botão, para o
 * teclado chegar lá. Apagar segue em dois toques.
 */
import Link from "next/link";
import { useState } from "react";

import { useUser } from "@/hooks/auth/AuthProvider";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import { faixaDePrazo, type PrioridadeDaTarefa, type Tarefa } from "@/lib/tarefas/tipos";
import { Check, Kanban, Trash } from "@/lib/ui/icons";
import { iniciaisDoNome } from "@/lib/ui/iniciais";
import { cn } from "@/lib/utils";

/** A categoria do v49: o prazo resumido em quatro. */
export type CategoriaV49 = "atrasada" | "hoje" | "proxima" | "feita";

export function categoriaV49(tarefa: Tarefa, agora: Date = new Date()): CategoriaV49 {
  const faixa = faixaDePrazo(tarefa, agora);
  if (faixa === "encerrada") return "feita";
  if (faixa === "atrasada") return "atrasada";
  if (faixa === "hoje") return "hoje";
  return "proxima";
}

const ESTILO_DA_PRIORIDADE: Record<PrioridadeDaTarefa, string> = {
  low: "bg-[var(--color-surface-elevated)] text-[var(--color-text-muted)]",
  medium: "bg-[var(--color-accent-soft)] text-[var(--color-accent)]",
  high: "bg-[var(--color-warning-bg)] text-[var(--color-warning-fg)]",
  urgent: "bg-[var(--color-error-bg)] text-[var(--color-error)]",
};

const UM_DIA_MS = 86_400_000;

function usePrazo() {
  const t = useT();
  const tag = useTagDeIdioma();
  return (iso: string | null): string => {
    if (!iso) return t("Sem prazo");
    const data = new Date(iso);
    const hoje = new Date();
    const inicioDeHoje = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate()).getTime();
    const inicioDoDia = new Date(data.getFullYear(), data.getMonth(), data.getDate()).getTime();
    const dias = Math.round((inicioDoDia - inicioDeHoje) / UM_DIA_MS);
    const dia =
      dias === 0
        ? t("Hoje")
        : dias === 1
          ? t("Amanhã")
          : dias === -1
            ? t("Ontem")
            : data.toLocaleDateString(tag, { day: "numeric", month: "short" }).replace(".", "");
    const meiaNoite = data.getHours() === 0 && data.getMinutes() === 0;
    return meiaNoite ? dia : `${dia}, ${data.toLocaleTimeString(tag, { hour: "2-digit", minute: "2-digit" })}`;
  };
}

function Linha({
  tarefa,
  podeEditar,
  nomeDoResponsavel,
  aoAlternarConcluida,
  aoEditar,
  aoApagar,
}: {
  tarefa: Tarefa;
  podeEditar: boolean;
  nomeDoResponsavel: string | null;
  aoAlternarConcluida: (t: Tarefa) => Promise<unknown>;
  aoEditar: (t: Tarefa) => void;
  aoApagar: (t: Tarefa) => Promise<unknown>;
}) {
  const t = useT();
  const prazo = usePrazo();
  const [ocupada, setOcupada] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const feita = categoriaV49(tarefa) === "feita";
  const atrasada = categoriaV49(tarefa) === "atrasada";

  const rotuloDaPrioridade: Record<PrioridadeDaTarefa, string> = {
    low: t("Baixa"),
    medium: t("Média"),
    high: t("Alta"),
    urgent: t("Urgente"),
  };

  async function comBloqueio(acao: () => Promise<unknown>) {
    setOcupada(true);
    try {
      await acao();
    } finally {
      setOcupada(false);
    }
  }

  const iniciais = nomeDoResponsavel ? iniciaisDoNome(nomeDoResponsavel) : null;

  return (
    <div
      data-rd-tarefas="linha"
      onClick={podeEditar ? () => aoEditar(tarefa) : undefined}
      className={cn(
        "group flex items-center gap-3 max-sm:flex-wrap max-sm:gap-y-2 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-3 transition-shadow hover:border-[var(--color-border-strong)] hover:shadow-[0_4px_12px_rgba(15,23,42,0.06)]",
        podeEditar && "cursor-pointer",
      )}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={feita}
        aria-label={feita ? t("Reabrir a tarefa") : t("Marcar como concluída")}
        disabled={ocupada || !podeEditar}
        onClick={(e) => {
          e.stopPropagation();
          void comBloqueio(() => aoAlternarConcluida(tarefa));
        }}
        className={cn(
          "relative inline-flex h-[22px] w-[22px] flex-none items-center justify-center rounded-full border-2 text-[var(--color-accent-fg)] transition-colors pointer-coarse:before:absolute pointer-coarse:before:-inset-3 pointer-coarse:before:content-['']",
          feita
            ? "border-[var(--color-success)] bg-[var(--color-success)]"
            : "border-[var(--color-border-strong)] bg-[var(--color-surface)] hover:border-[var(--color-accent)]",
        )}
      >
        {feita ? <Check size={12} weight="bold" aria-hidden /> : null}
      </button>

      <div className="flex min-w-0 flex-1 flex-col gap-1 max-sm:basis-[calc(100%-74px)]">
        {podeEditar ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              aoEditar(tarefa);
            }}
            className={cn(
              "truncate text-left text-sm font-semibold text-[var(--color-text)]",
              feita && "text-[var(--color-text-muted)] line-through",
            )}
          >
            {tarefa.title}
          </button>
        ) : (
          <span
            className={cn(
              "truncate text-sm font-semibold",
              feita && "text-[var(--color-text-muted)] line-through",
            )}
          >
            {tarefa.title}
          </span>
        )}
        {tarefa.lead ? (
          <Link
            href={`/app/leads/${tarefa.lead.id}`}
            onClick={(e) => e.stopPropagation()}
            title={tarefa.lead.title}
            className="inline-flex min-w-0 max-w-full items-center gap-1.5 self-start text-xs font-semibold text-[var(--color-accent)] hover:underline"
          >
            <Kanban size={13} aria-hidden className="flex-none" />
            <span className="truncate">{tarefa.lead.title}</span>
          </Link>
        ) : null}
      </div>

      <span
        className={cn(
          "inline-flex h-5 flex-none items-center rounded-full px-2 text-2xs font-semibold max-sm:order-2 max-sm:ml-[34px]",
          ESTILO_DA_PRIORIDADE[tarefa.priority],
        )}
      >
        {rotuloDaPrioridade[tarefa.priority]}
      </span>
      {/* A ROTINA (migration 1055): a série e as ocorrências levam o mesmo selo. */}
      {tarefa.recurrence || tarefa.recurrence_source_id ? (
        <span className="inline-flex h-5 flex-none items-center rounded-full border border-[var(--color-border)] px-2 text-2xs font-semibold text-[var(--color-text-muted)] max-sm:order-2">
          {t("Rotina")}
        </span>
      ) : null}
      <span
        className={cn(
          "min-w-[130px] flex-none whitespace-nowrap text-right text-sm tabular-nums max-sm:order-2 max-sm:min-w-0 max-sm:text-left max-sm:text-xs",
          atrasada ? "font-semibold text-[var(--color-error)]" : "font-medium text-[var(--color-text-muted)]",
        )}
      >
        {prazo(tarefa.due_date)}
      </span>
      <span
        title={nomeDoResponsavel ?? t("Sem responsável")}
        aria-label={nomeDoResponsavel ?? t("Sem responsável")}
        className={cn(
          "inline-flex h-[26px] w-[26px] flex-none items-center justify-center rounded-full text-2xs font-bold max-sm:order-2 max-sm:ml-auto",
          iniciais
            ? "bg-[var(--color-accent)] text-[var(--color-accent-fg)]"
            : "border border-dashed border-[var(--color-border-strong)] text-[var(--color-text-muted)]",
        )}
      >
        {iniciais ?? "—"}
      </span>

      {podeEditar ? (
        confirmando ? (
          <button
            type="button"
            disabled={ocupada}
            onClick={(e) => {
              e.stopPropagation();
              void comBloqueio(() => aoApagar(tarefa));
            }}
            className="h-7 flex-none max-sm:order-1 rounded-md bg-[var(--color-error)] px-2 text-2xs font-semibold text-[var(--color-accent-fg)]"
          >
            {t("Confirmar")}
          </button>
        ) : (
          <button
            type="button"
            aria-label={t("Apagar a tarefa")}
            onClick={(e) => {
              e.stopPropagation();
              setConfirmando(true);
            }}
            onBlur={() => setConfirmando(false)}
            className="inline-flex h-7 w-7 flex-none max-sm:order-1 items-center justify-center rounded-md text-[var(--color-text-muted)] transition-opacity hover:bg-[var(--color-surface-elevated)] focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100"
          >
            <Trash size={14} aria-hidden />
          </button>
        )
      ) : null}
    </div>
  );
}

export function ListaDeTarefasV49({
  tarefas,
  podeEditar,
  aoAlternarConcluida,
  aoEditar,
  aoApagar,
}: {
  tarefas: Tarefa[];
  podeEditar: boolean;
  aoAlternarConcluida: (tarefa: Tarefa) => Promise<unknown>;
  aoEditar: (tarefa: Tarefa) => void;
  aoApagar: (tarefa: Tarefa) => Promise<unknown>;
}) {
  const t = useT();
  const usuario = useUser();
  const membros = useAssignableMembers(podeEditar);
  const nomes = new Map((membros.data ?? []).map((m) => [m.user_id, m.full_name]));

  function nomeDoResponsavel(tarefa: Tarefa): string | null {
    if (!tarefa.assigned_to) return null;
    if (tarefa.assigned_to === usuario.id) return nomes.get(usuario.id) ?? t("Eu");
    return nomes.get(tarefa.assigned_to) ?? null;
  }

  const ordenadas = [...tarefas].sort((a, b) => {
    if (!a.due_date) return b.due_date ? 1 : 0;
    if (!b.due_date) return -1;
    return a.due_date.localeCompare(b.due_date);
  });

  const grupos: Array<{ id: CategoriaV49; nome: string }> = [
    { id: "atrasada", nome: t("Atrasadas") },
    { id: "hoje", nome: t("Hoje") },
    { id: "proxima", nome: t("Próximas") },
    { id: "feita", nome: t("Concluídas") },
  ];
  const comLinhas = grupos
    .map((g) => ({ ...g, tarefas: ordenadas.filter((x) => categoriaV49(x) === g.id) }))
    .filter((g) => g.tarefas.length > 0);

  if (comLinhas.length === 0) {
    return (
      <div
        data-rd-tarefas="vazio"
        className="flex flex-col items-center gap-1.5 rounded-xl border border-dashed border-[var(--color-border-strong)] px-4 py-12 text-center"
      >
        <p className="text-base font-semibold">{t("Nenhuma tarefa por aqui")}</p>
        <p className="text-sm text-[var(--color-text-muted)]">
          {t("Enquanto isto estiver vazio, o que foi combinado vive só na memória de alguém.")}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-[22px]" data-rd-tarefas="lista">
      {comLinhas.map((g) => (
        <section key={g.id} aria-label={g.nome} className="flex flex-col gap-2" data-rd-tarefas="grupo">
          <div className="flex items-center gap-2">
            <h2
              className={cn(
                "m-0 text-sm font-bold uppercase tracking-[0.04em]",
                g.id === "atrasada"
                  ? "text-[var(--color-error)]"
                  : g.id === "feita"
                    ? "text-[var(--color-text-muted)]"
                    : "text-[var(--color-text)]",
              )}
            >
              {g.nome}
            </h2>
            <span className="inline-flex h-5 min-w-[22px] items-center justify-center rounded-full bg-[var(--color-surface-elevated)] px-1.5 text-xs font-semibold tabular-nums">
              {g.tarefas.length}
            </span>
          </div>
          {g.tarefas.map((tarefa) => (
            <Linha
              key={tarefa.id}
              tarefa={tarefa}
              podeEditar={podeEditar}
              nomeDoResponsavel={nomeDoResponsavel(tarefa)}
              aoAlternarConcluida={aoAlternarConcluida}
              aoEditar={aoEditar}
              aoApagar={aoApagar}
            />
          ))}
        </section>
      ))}
    </div>
  );
}
