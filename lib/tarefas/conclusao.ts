/**
 * O QUE ACONTECE QUANDO UMA TAREFA FECHA — uma regra, duas portas.
 *
 * As portas: a edição da tela (`PATCH /api/v1/tasks/[id]`) e o agente de IA
 * (`crm_complete_task`, `lib/mcp/tools/tarefas.ts`). As duas precisam do MESMO
 * desfecho: a linha `task_completed` na linha do tempo do negócio e a próxima
 * ocorrência da série (migration 1055). Escrita duas vezes, a primeira
 * divergência seria invisível — a tarefa concluída pela IA não geraria a
 * próxima da série, e ninguém ligaria uma coisa à outra.
 *
 * Só quando a tarefa FECHOU AGORA (`statusAntes !== "done"`): concluir de novo
 * não grava uma segunda linha na timeline nem uma segunda ocorrência.
 */
import type { Actor } from "@/lib/api/handlers/types";
import type { Db } from "@/lib/db";
import { registraAtividadeDaTarefa } from "@/lib/tarefas/atividade";
import { criarProximaSemDerrubar } from "@/lib/tarefas/recorrencia";
import type { Tarefa } from "@/lib/tarefas/tipos";

export interface FechamentoDaTarefa {
  organizationId: string;
  tarefa: Pick<Tarefa, "id" | "title" | "due_date" | "priority" | "lead_id" | "contact_id" | "status"> & {
    recurrence_source_id?: string | null;
  };
  /** A situação lida ANTES da edição. `null` = não foi possível ler. */
  antes: { status?: string | null; recurrence_source_id?: string | null; due_date?: string | null } | null;
  actor: Actor;
}

/** `true` quando esta edição é a que fechou a tarefa. */
export function fechouAgora(f: Pick<FechamentoDaTarefa, "tarefa" | "antes">): boolean {
  return f.tarefa.status === "done" && f.antes?.status !== "done";
}

/**
 * Linha do tempo + próxima ocorrência, se a tarefa fechou agora. Nenhuma das
 * duas derruba quem chama: a conclusão já está gravada, e o cron
 * `task-recurrence` cria a próxima na rodada seguinte se esta falhar.
 */
export async function efeitosDaConclusao(db: Db, f: FechamentoDaTarefa): Promise<boolean> {
  if (!fechouAgora(f)) return false;

  await registraAtividadeDaTarefa(db, {
    organizationId: f.organizationId,
    tarefa: f.tarefa,
    tipo: "task_completed",
    actor: f.actor,
  });

  await criarProximaSemDerrubar(db, {
    id: f.tarefa.id,
    organization_id: f.organizationId,
    recurrence_source_id: f.tarefa.recurrence_source_id ?? f.antes?.recurrence_source_id ?? null,
    due_date: f.tarefa.due_date ?? f.antes?.due_date ?? null,
  });
  return true;
}
