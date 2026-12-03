/**
 * De onde uma `crm_tasks` nasceu — vocabulário ABERTO (sem CHECK no banco,
 * CLAUDE.md doutrina de Migrations). `null`/ausente = criada à mão.
 */
export type TaskSourceKind = "promised_proposal" | "promised_followup" | "ai_agent" | "followup";

export const TASK_SOURCE_LABELS: Record<TaskSourceKind, string> = {
  promised_proposal: "Promessa de proposta detectada pelo assistente",
  promised_followup: "Compromisso detectado pelo assistente",
  /** Criada pelo agente de IA no atendimento (`crm_create_task`). É também a régua do teto por contato. */
  ai_agent: "Criada pelo agente de IA no atendimento",
  followup: "Criada por um fluxo de follow-up",
};

/**
 * A tarefa criada pelo nó `internal_task` de um fluxo de follow-up (#5345). O
 * vínculo com a execução e o nó mora em `followup_enrollment_id`/`followup_node_id`
 * (migration 1087).
 */
export const ORIGEM_FLUXO_DE_FOLLOWUP: TaskSourceKind = "followup";
