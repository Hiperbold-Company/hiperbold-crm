"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useUser } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";
import { useMarcaDoInicio } from "@/lib/redesign/inicio";
import { ArrowsClockwise, CalendarBlank, ListChecks, Plus } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import { useTasks } from "@/hooks/tasks/useTasks";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import { responsavelDoFiltro, type FiltroDeResponsavel } from "@/lib/tarefas/filtro-de-responsavel";
import type { NovaTarefa, SituacaoDaTarefa, Tarefa } from "@/lib/tarefas/tipos";

import { CalendarioDeTarefas } from "./CalendarioDeTarefas";
import { FormularioDeTarefa } from "./FormularioDeTarefa";
import { ListaDeTarefas } from "./ListaDeTarefas";
import { categoriaV49, ListaDeTarefasV49, type CategoriaV49 } from "./ListaDeTarefasV49";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";

/** "aberto" não é uma situação do banco: é o filtro que a tela abre por padrão. */
type FiltroDeSituacao = "aberto" | SituacaoDaTarefa;

/** Um funil do seletor. A lista vem da página (servidor): `GET /api/v1/pipelines` exige manager. */
export interface FunilDoFiltro {
  id: string;
  name: string;
}

export function TarefasClient({
  podeEditar,
  minhasDeInicio = false,
  funis = [],
}: {
  podeEditar: boolean;
  minhasDeInicio?: boolean;
  funis?: FunilDoFiltro[];
}) {
  const t = useT();
  const rd = useMarcaDoInicio();
  const ligado = useRedesign();
  const usuario = useUser();
  // Só do redesign: o chip de prazo (filtro da tela, sobre o que já veio) e
  // "Mostrar concluídas" (pede a lista sem o filtro de em aberto).
  const [chip, setChip] = useState<"todas" | Exclude<CategoriaV49, "feita">>("todas");
  const [mostrarConcluidas, setMostrarConcluidas] = useState(false);
  const [modo, setModo] = useState<"lista" | "calendario">("lista");
  const [situacao, setSituacao] = useState<FiltroDeSituacao>("aberto");
  const [responsavel, setResponsavel] = useState<FiltroDeResponsavel>(minhasDeInicio ? "eu" : "todos");
  // `/team/assignable` exige agent: o viewer tomaria 403 (e um authz.denied no
  // audit) a cada visita. Ele fica com Todos, Minhas e Sem responsável.
  const { data: membros } = useAssignableMembers(podeEditar);
  // "todos" = sem filtro (a tela abre assim). Qualquer outro valor é o id de um funil.
  const [funil, setFunil] = useState<string>("todos");
  const [emEdicao, setEmEdicao] = useState<Tarefa | null>(null);
  const [formAberto, setFormAberto] = useState(false);
  const [prazoSugerido, setPrazoSugerido] = useState<string | undefined>();
  // A CHAVE DE REMONTAGEM do formulário. Ele lê o estado inicial das props
  // (nada de `useEffect` sincronizando), então abrir duas vezes seguidas o
  // "Nova tarefa" precisa de uma chave NOVA — senão a segunda abertura traz o
  // que ficou digitado na primeira.
  const [aberturas, setAberturas] = useState(0);

  const {
    tarefas,
    carregando,
    falhou,
    recarregar,
    criarTarefa,
    editarTarefa,
    apagarTarefa,
    alternarConcluida,
  } = useTasks({
    ...(situacao !== "aberto"
      ? { status: situacao }
      : ligado && mostrarConcluidas
        ? {}
        : { aberto: true }),
    assigned_to: responsavelDoFiltro(responsavel),
    pipeline_id: funil === "todos" ? undefined : funil,
  });

  function abrirNova(dia?: string) {
    setEmEdicao(null);
    setPrazoSugerido(dia);
    setAberturas((n) => n + 1);
    setFormAberto(true);
  }

  function abrirEdicao(tarefa: Tarefa) {
    setEmEdicao(tarefa);
    setPrazoSugerido(undefined);
    setAberturas((n) => n + 1);
    setFormAberto(true);
  }

  async function salvar(entrada: NovaTarefa) {
    if (emEdicao) await editarTarefa(emEdicao.id, entrada);
    else await criarTarefa(entrada);
  }

  if (ligado) {
    // Cancelada não entra na lista do v49 (nem no "Mostrar concluídas"); só
    // aparece escolhendo a situação Cancelada em "Mais filtros".
    const doEscopo = situacao === "cancelled" ? tarefas : tarefas.filter((x) => x.status !== "cancelled");
    const abertas = doEscopo.filter((x) => categoriaV49(x) !== "feita");
    const contar = (c: CategoriaV49) => doEscopo.filter((x) => categoriaV49(x) === c).length;
    const visiveis = chip === "todas" ? doEscopo : doEscopo.filter((x) => categoriaV49(x) === chip);
    const chips: Array<{ id: typeof chip; nome: string; n: number; alerta?: boolean }> = [
      { id: "todas", nome: t("Todas"), n: abertas.length },
      { id: "atrasada", nome: t("Atrasadas"), n: contar("atrasada"), alerta: true },
      { id: "hoje", nome: t("Hoje"), n: contar("hoje") },
      { id: "proxima", nome: t("Próximas"), n: contar("proxima") },
    ];
    const daEquipe = responsavel !== "eu";
    const classeDoSeg = (on: boolean) =>
      cn(
        "rounded-[7px] px-3.5 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--color-accent-soft)]",
        on
          ? "bg-[var(--color-surface)] font-semibold text-[var(--color-text)] shadow-[0_1px_2px_rgba(15,23,42,0.12)]"
          : "font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)]",
      );

    return (
      <div className="flex min-h-0 flex-1 flex-col bg-[var(--color-bg)] text-[var(--color-text)]" data-rd-tarefas="tela">
        <header className="flex flex-col gap-3.5 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-6 pb-3.5 pt-[18px]">
          <div className="flex flex-wrap items-center gap-3.5" data-rd-tarefas="cabecalho">
            <h1 className="m-0 text-[22px] font-bold">{t("Tarefas")}</h1>
            <div
              className="hidden gap-0.5 rounded-[9px] bg-[var(--color-surface-elevated)] p-[3px] md:inline-flex"
              role="group"
              aria-label={t("Visão")}
              data-rd-tarefas="visoes"
            >
              <button type="button" aria-pressed={modo === "lista"} onClick={() => setModo("lista")} className={classeDoSeg(modo === "lista")}>
                {t("Lista")}
              </button>
              <button
                type="button"
                aria-pressed={modo === "calendario"}
                onClick={() => setModo("calendario")}
                className={classeDoSeg(modo === "calendario")}
              >
                {t("Calendário")}
              </button>
            </div>
            <div className="flex-1" />
            <span className="text-sm text-[var(--color-text-muted)]" data-rd-tarefas="resumo">
              {(abertas.length === 1 ? t("{n} tarefa em aberto") : t("{n} tarefas em aberto")).replace(
                "{n}",
                String(abertas.length),
              )}
            </span>
            {podeEditar && (
              <Button className="gap-1.5" onClick={() => abrirNova()}>
                <Plus size={14} weight="bold" aria-hidden />
                {t("Nova tarefa")}
              </Button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2" data-rd-tarefas="filtros">
            <div
              className="inline-flex gap-0.5 rounded-[9px] bg-[var(--color-surface-elevated)] p-[3px]"
              role="group"
              aria-label={t("De quem")}
            >
              <button type="button" aria-pressed={!daEquipe} onClick={() => setResponsavel("eu")} className={classeDoSeg(!daEquipe)}>
                {t("Minhas")}
              </button>
              <button
                type="button"
                aria-pressed={daEquipe}
                onClick={() => setResponsavel("todos")}
                className={classeDoSeg(daEquipe)}
              >
                {t("Da equipe")}
              </button>
            </div>
            <span aria-hidden className="mx-1 h-[22px] w-px bg-[var(--color-border)]" />
            {chips.map((c) => {
              const on = chip === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setChip(c.id)}
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm",
                    on
                      ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-semibold text-[var(--color-accent)]"
                      : "border-[var(--color-border-strong)] bg-[var(--color-surface)] font-medium text-[var(--color-text)] hover:bg-[var(--color-surface-elevated)]",
                  )}
                >
                  {c.nome}
                  <span
                    className={cn(
                      "text-xs font-semibold tabular-nums",
                      c.alerta && c.n > 0
                        ? "text-[var(--color-error)]"
                        : on
                          ? "text-[var(--color-accent)]"
                          : "text-[var(--color-text-muted)]",
                    )}
                  >
                    {c.n}
                  </span>
                </button>
              );
            })}
            <div className="flex-1" />
            <details className="relative" data-rd-tarefas="mais-filtros">
              <summary className="cursor-pointer list-none rounded-md px-2 py-1 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
                {t("Mais filtros")}
              </summary>
              <div className="absolute right-0 z-20 mt-1 flex w-[220px] flex-col gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3 shadow-[0_8px_24px_rgba(15,23,42,0.12)]">
                <Select value={situacao} onValueChange={(v) => setSituacao(v as FiltroDeSituacao)}>
                  <SelectTrigger aria-label={t("Situação")} className="h-9 w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="aberto">{t("Em aberto")}</SelectItem>
                    <SelectItem value="pending">{t("Pendente")}</SelectItem>
                    <SelectItem value="in_progress">{t("Em andamento")}</SelectItem>
                    <SelectItem value="done">{t("Concluída")}</SelectItem>
                    <SelectItem value="cancelled">{t("Cancelada")}</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={responsavel} onValueChange={(v) => setResponsavel(v as FiltroDeResponsavel)}>
                  <SelectTrigger aria-label={t("Responsável")} className="h-9 w-full text-xs" data-testid="tarefas-filtro-responsavel">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="todos">{t("Todos")}</SelectItem>
                    <SelectItem value="eu">{t("Minhas")}</SelectItem>
                    {(membros ?? [])
                      .filter((m) => m.user_id !== usuario.id)
                      .map((m) => (
                        <SelectItem key={m.user_id} value={m.user_id}>
                          {rotuloDoMembro(m, t)}
                        </SelectItem>
                      ))}
                    <SelectItem value="ninguem">{t("Sem responsável")}</SelectItem>
                  </SelectContent>
                </Select>
                {funis.length > 1 && (
                  <Select value={funil} onValueChange={setFunil}>
                    <SelectTrigger aria-label={t("Funil")} className="h-9 w-full text-xs" data-testid="tarefas-filtro-funil">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="todos">{t("Todos os funis")}</SelectItem>
                      {funis.map((f) => (
                        <SelectItem key={f.id} value={f.id}>
                          {f.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                <Button variant="outline" size="sm" className="gap-1.5 text-xs" onClick={() => recarregar()} disabled={carregando}>
                  <ArrowsClockwise size={14} className={cn(carregando && "animate-spin")} aria-hidden />
                  {t("Atualizar")}
                </Button>
              </div>
            </details>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-sm text-[var(--color-text-muted)]">
              <input
                type="checkbox"
                checked={mostrarConcluidas}
                onChange={(e) => setMostrarConcluidas(e.target.checked)}
              />
              {t("Mostrar concluídas")}
            </label>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          {falhou ? (
            <div className="rounded-xl border border-[var(--color-error)] bg-[var(--color-error-bg)] p-6 text-center">
              <p className="text-sm font-medium text-[var(--color-error)]">{t("Não foi possível carregar as tarefas.")}</p>
              <Button variant="outline" size="sm" className="mt-3 text-xs" onClick={() => recarregar()}>
                {t("Tentar novamente")}
              </Button>
            </div>
          ) : carregando ? (
            <div className="space-y-2" aria-busy>
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-14 animate-pulse rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)]" />
              ))}
            </div>
          ) : (
            <>
              {modo === "calendario" && (
                <div data-testid="tarefas-calendario" className="hidden md:block">
                  <CalendarioDeTarefas
                    tarefas={visiveis}
                    podeEditar={podeEditar}
                    aoAbrirTarefa={abrirEdicao}
                    aoClicarNoDia={abrirNova}
                  />
                </div>
              )}
              <div data-testid="tarefas-lista" className={cn(modo === "calendario" && "md:hidden")}>
                <ListaDeTarefasV49
                  tarefas={visiveis}
                  podeEditar={podeEditar}
                  aoAlternarConcluida={alternarConcluida}
                  aoEditar={abrirEdicao}
                  aoApagar={(tarefa) => apagarTarefa(tarefa.id)}
                />
              </div>
            </>
          )}
        </div>
        <FormularioDeTarefa
          key={aberturas}
          aberto={formAberto}
          aoMudarAbertura={setFormAberto}
          tarefa={emEdicao}
          prazoSugerido={prazoSugerido}
          responsavelPadrao={
            responsavel === "eu"
              ? usuario.id
              : responsavel === "todos" || responsavel === "ninguem"
                ? undefined
                : responsavel
          }
          aoSalvar={salvar}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 sm:p-6" data-rd-inicio={rd("tarefas-tela")}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between" data-rd-inicio={rd("tarefas-cabecalho")}>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("Tarefas")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t(
              "O que ficou combinado, com prazo. Tarefa presa a um negócio aparece na linha do tempo dele.",
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2" data-rd-inicio={rd("tarefas-filtros")}>
          <Select
            value={situacao}
            onValueChange={(v) => setSituacao(v as FiltroDeSituacao)}
          >
            <SelectTrigger className="h-11 w-[168px] text-xs lg:h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="aberto">{t("Em aberto")}</SelectItem>
              <SelectItem value="pending">{t("Pendente")}</SelectItem>
              <SelectItem value="in_progress">{t("Em andamento")}</SelectItem>
              <SelectItem value="done">{t("Concluída")}</SelectItem>
              <SelectItem value="cancelled">{t("Cancelada")}</SelectItem>
            </SelectContent>
          </Select>

          <Select value={responsavel} onValueChange={(v) => setResponsavel(v as FiltroDeResponsavel)}>
            <SelectTrigger aria-label={t("Responsável")} className="h-11 w-[168px] text-xs lg:h-9" data-testid="tarefas-filtro-responsavel">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">{t("Todos")}</SelectItem>
              <SelectItem value="eu">{t("Minhas")}</SelectItem>
              {(membros ?? [])
                .filter((m) => m.user_id !== usuario.id)
                .map((m) => (
                  <SelectItem key={m.user_id} value={m.user_id}>
                    {rotuloDoMembro(m, t)}
                  </SelectItem>
                ))}
              <SelectItem value="ninguem">{t("Sem responsável")}</SelectItem>
            </SelectContent>
          </Select>

          {/* Com um funil só não há o que escolher: o seletor aparece quando há dois ou mais. */}
          {funis.length > 1 && (
            <Select value={funil} onValueChange={setFunil}>
              <SelectTrigger aria-label={t("Funil")} className="h-11 w-[168px] text-xs lg:h-9" data-testid="tarefas-filtro-funil">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">{t("Todos os funis")}</SelectItem>
                {funis.map((f) => (
                  <SelectItem key={f.id} value={f.id}>
                    {f.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {/* O calendário tem 7 colunas: a 390px não cabe, e no celular fica a lista. */}
          <div className="hidden items-center gap-0.5 rounded-md border bg-muted p-0.5 md:flex" data-rd-inicio={rd("tarefas-visoes")}>
            <button
              type="button"
              onClick={() => setModo("lista")}
              aria-pressed={modo === "lista"}
              className={cn(
                "flex min-h-11 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors lg:min-h-0",
                modo === "lista"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <ListChecks size={14} aria-hidden />
              {t("Lista")}
            </button>
            <button
              type="button"
              onClick={() => setModo("calendario")}
              aria-pressed={modo === "calendario"}
              className={cn(
                "flex min-h-11 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors lg:min-h-0",
                modo === "calendario"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <CalendarBlank size={14} aria-hidden />
              {t("Calendário")}
            </button>
          </div>

          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs md:h-9"
            onClick={() => recarregar()}
            disabled={carregando}
          >
            <ArrowsClockwise size={14} className={cn(carregando && "animate-spin")} aria-hidden />
            {t("Atualizar")}
          </Button>

          {podeEditar && (
            <Button size="sm" className="gap-1.5 text-xs md:h-9" onClick={() => abrirNova()}>
              <Plus size={14} aria-hidden />
              {t("Nova tarefa")}
            </Button>
          )}
        </div>
      </div>

      {falhou ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-center" data-rd-inicio={rd("tarefas-falha")}>
          <p className="text-sm font-medium text-destructive">
            {t("Não foi possível carregar as tarefas.")}
          </p>
          <Button variant="outline" size="sm" className="mt-3 text-xs" onClick={() => recarregar()}>
            {t("Tentar novamente")}
          </Button>
        </div>
      ) : carregando ? (
        <div className="space-y-3" aria-busy>
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-14 animate-pulse rounded-lg border bg-card" />
          ))}
        </div>
      ) : (
        <>
          {/* A MESMA régua `md` que esconde o seletor esconde o calendário:
              escolhido no tablet deitado e girado para o celular, ele não pode
              ficar preso na tela sem o botão de voltar para a lista. */}
          {modo === "calendario" && (
            <div data-testid="tarefas-calendario" className="hidden md:block">
              <CalendarioDeTarefas
                tarefas={tarefas}
                podeEditar={podeEditar}
                aoAbrirTarefa={abrirEdicao}
                aoClicarNoDia={abrirNova}
              />
            </div>
          )}
          <div data-testid="tarefas-lista" className={cn(modo === "calendario" && "md:hidden")}>
            <ListaDeTarefas
              tarefas={tarefas}
              podeEditar={podeEditar}
              aoAlternarConcluida={alternarConcluida}
              aoEditar={abrirEdicao}
              aoApagar={(tarefa) => apagarTarefa(tarefa.id)}
            />
          </div>
        </>
      )}

      <FormularioDeTarefa
        key={aberturas}
        aberto={formAberto}
        aoMudarAbertura={setFormAberto}
        tarefa={emEdicao}
        prazoSugerido={prazoSugerido}
        // Filtrando por alguém, a tarefa nova nasce DESSA pessoa: a lista que
        // está na tela filtra por ela, e uma tarefa sem responsável sumiria logo
        // depois de salva. Com "Todos" ou "Sem responsável", nasce sem dono.
        responsavelPadrao={
          responsavel === "eu"
            ? usuario.id
            : responsavel === "todos" || responsavel === "ninguem"
              ? undefined
              : responsavel
        }
        aoSalvar={salvar}
      />
    </div>
  );
}
