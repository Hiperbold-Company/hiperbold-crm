import { assertAgentOperationPg, type AgentOperationContext } from "@/lib/ai/agents/operation";
import { assertApprovedReplyPg } from "@/lib/ai/replies/delivery";
import { assertMeetingDeliveryPg } from "@/lib/agenda/meet-delivery";
import { claimOfJob } from "@/lib/agent-engine/queue/claim";
import { withAgendaEffect, guardAgendaEffect } from "@/lib/agenda/efeito";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Queryable, JobRow } from "@/lib/agent-engine/queue/queue";
import type { ToolSet } from "@/lib/agent-engine/edge/llm/run-model-call";
import {
  assertCurrentServiceBoundary,
  motivoDoCasoForaDaFronteira,
  parseServiceBoundary,
  type CurrentServiceBoundary,
  type ServiceBoundary,
  StaleServiceBoundaryError,
} from "./fronteira";

const execution = new AsyncLocalStorage<{
  db: Queryable;
  boundary: ServiceBoundary | null;
  job?: JobRow;
  agentOperation?: AgentOperationContext;
}>();
export const SERVICE_BOUNDARY_SQL = `select c.organization_id, c.contact_id, c.id as conversation_id,
 c.service_revision::float8 as service_revision, c.current_demanda_id as demanda_id,
 d.revision::float8 as demanda_revision, c.status, d.fechada_em::text as demanda_fechada_em
 from conversations c left join demandas d on d.id=c.current_demanda_id and d.organization_id=c.organization_id and d.contact_id=c.contact_id
 where c.organization_id=$1 and c.id=$2`;
export async function readCurrentServiceBoundary(
  db: Queryable,
  org: string,
  conversation: string,
): Promise<CurrentServiceBoundary | null> {
  const { rows } = await db.query<CurrentServiceBoundary>(SERVICE_BOUNDARY_SQL, [
    org,
    conversation,
  ]);
  return rows[0] ?? null;
}
/**
 * Regra de comparação da fronteira (porte do oficial #5336/#6143).
 *
 * `caso` é a referência ESTÁVEL do retorno da equipe ao caso — conversa +
 * atendimento + demanda por ID, sem `demandas.revision`: editar próximo passo ou
 * prazo da MESMA demanda não pode matar o envio já enfileirado. `snapshot` é a
 * regra de todo o resto (turnos, entregas, operador), onde a revisão faz parte
 * da identidade do trabalho — e continua sendo o padrão.
 */
export type RegraDaFronteira = "snapshot" | "caso";
export function regraDaFronteiraDoJob(kind: string): RegraDaFronteira {
  return kind === "case_reply_turn" ? "caso" : "snapshot";
}
/** Aplica a regra a uma fronteira já lida. Lança `StaleServiceBoundaryError`. */
export function assertFronteiraPelaRegra(
  boundary: ServiceBoundary | null,
  current: CurrentServiceBoundary | null,
  regra: RegraDaFronteira,
): void {
  if (regra === "caso") {
    if (motivoDoCasoForaDaFronteira(boundary, current) !== null) throw new StaleServiceBoundaryError();
    return;
  }
  assertCurrentServiceBoundary(boundary, current);
}
export async function requireCurrentServiceBoundary(
  db: Queryable,
  boundary: ServiceBoundary | null,
  regra: RegraDaFronteira = "snapshot",
): Promise<void> {
  assertFronteiraPelaRegra(
    boundary,
    boundary
      ? await readCurrentServiceBoundary(db, boundary.organization_id, boundary.conversation_id)
      : null,
    regra,
  );
}
export function currentExecutionBoundary(): ServiceBoundary | null {
  return execution.getStore()?.boundary ?? null;
}
export function currentExecutionJob(): JobRow | null {
  return execution.getStore()?.job ?? null;
}
export function currentExecutionAgentOperation(): AgentOperationContext | null {
  return execution.getStore()?.agentOperation ?? null;
}
export function setExecutionAgentOperation(context: AgentOperationContext): void {
  const scope = execution.getStore();
  if (scope) scope.agentOperation = context;
}
/** O lease original não volta a autorizar o turno depois de Assumir → Devolver.
 * A atribuição invalida apenas trabalhos autônomos; aprovação humana, entrega
 * de compromisso e operador têm outra autoridade e não passam por esta regra.
 *
 * E o turno que começou ANTES da devolução (`metadata.ia_retomada.em` depois do
 * claim) também não vale: ele leu a conversa de antes da pessoa, e a passagem que
 * ele fizesse agora calaria de novo a IA que acabou de voltar.
 */
export async function requireCurrentAutonomousTurn(
  db: Queryable,
  job: Pick<
    JobRow,
    "id" | "organization_id" | "contact_id" | "kind" | "locked_by" | "claim_acquired_at"
  >,
): Promise<void> {
  if (!["inbound_turn", "followup_turn", "case_reply_turn"].includes(job.kind)) return;
  const claim = claimOfJob(job);
  if (!claim) throw new StaleServiceBoundaryError();
  const { rows } = await db.query<{ current: boolean }>(
    `select exists(select 1 from job_queue j where j.organization_id=$1 and j.id=$2
      and j.contact_id=$3 and j.kind=$4 and j.status='running'
      and j.locked_by=$5 and j.locked_at=$6::timestamptz
      and not public.fn_autonomous_turn_revoked($1,j.id)
      and not exists (select 1 from conversations c
        where c.organization_id=j.organization_id
          and c.id::text = coalesce(j.payload #>> '{service_boundary,conversation_id}', j.payload->>'conversation_id')
          -- CASE e não AND: a ordem do AND não é garantida, e um texto fora do formato
          -- derrubaria a consulta no cast em vez de ser ignorado.
          and case when (c.metadata #>> '{ia_retomada,em}') ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}'
                   then (c.metadata #>> '{ia_retomada,em}')::timestamptz > j.locked_at
                   else false end)) as current`,
    [job.organization_id, job.id, job.contact_id, job.kind, claim.worker_id, claim.acquired_at],
  );
  if (!rows[0]?.current) throw new StaleServiceBoundaryError();
}
export async function guardServiceEffect(): Promise<void> {
  const scope = execution.getStore();
  if (scope?.job) await requireCurrentAutonomousTurn(scope.db, scope.job);
  if (scope?.agentOperation) await assertAgentOperationPg(scope.db, scope.agentOperation);
  if (scope)
    await requireCurrentServiceBoundary(
      scope.db,
      scope.boundary,
      regraDaFronteiraDoJob(scope.job?.kind ?? ""),
    );
  if (scope?.job?.kind === "transactional_delivery") {
    const claim = claimOfJob(scope.job);
    if (!claim) assertCurrentServiceBoundary(null, null);
    await assertMeetingDeliveryPg(scope.db, {
      organizationId: scope.job.organization_id,
      jobId: scope.job.id,
      jobClaim: claim!,
    });
  }
  if (scope?.job?.kind === "approved_reply") {
    const claim = claimOfJob(scope.job);
    if (!claim) assertCurrentServiceBoundary(null, null);
    await assertApprovedReplyPg(scope.db, {
      organizationId: scope.job.organization_id,
      jobId: scope.job.id,
      jobClaim: claim!,
    });
  }
  await guardAgendaEffect();
}
/** Continuação sem job (ex.: decisão humana sobre um caso já existente). */
export async function withServiceBoundary<T>(
  db: Queryable,
  boundary: ServiceBoundary | null,
  action: () => Promise<T>,
): Promise<T> {
  await requireCurrentServiceBoundary(db, boundary);
  return execution.run({ db, boundary }, action);
}
/** Trabalho legado é stale. Flywheel/watchdog sem contato não são atendimento. */
export async function withServiceJob<T>(
  db: Queryable,
  job: JobRow,
  action: () => Promise<T>,
): Promise<T> {
  if (
    ![
      "inbound_turn",
      "followup_turn",
      "case_reply_turn",
      "operator_turn",
      "transactional_delivery",
      "approved_reply",
    ].includes(job.kind)
  )
    return action();
  const boundary = parseServiceBoundary(job.payload.service_boundary);
  if (
    boundary &&
    (boundary.organization_id !== job.organization_id || boundary.contact_id !== job.contact_id)
  ) {
    assertCurrentServiceBoundary(null, null);
  }
  await requireCurrentServiceBoundary(db, boundary, regraDaFronteiraDoJob(job.kind));
  await requireCurrentAutonomousTurn(db, job);
  return execution.run({ db, boundary, job }, () =>
    job.kind === "followup_turn" && job.contact_id
      ? withAgendaEffect(
          db,
          {
            organizationId: job.organization_id,
            contactId: job.contact_id,
            jobId: job.id,
            jobClaim: claimOfJob(job),
            enrollmentId:
              typeof job.payload.followup_enrollment_id === "string"
                ? job.payload.followup_enrollment_id
                : undefined,
            nodeId: typeof job.payload.node_id === "string" ? job.payload.node_id : undefined,
          },
          action,
        )
      : action(),
  );
}
/** Guarda no execute real. Tools desconhecidas são mutáveis por default. */
export function guardServiceTools(tools: ToolSet | undefined): ToolSet | undefined {
  if (!tools || !execution.getStore()) return tools;
  const reads = new Set([
    "get_lead_context",
    "get_lead_note",
    "search_knowledge",
    "read_skill_reference",
    // Leitura do banco externo (Fase 5): não toca o CRM, então não há efeito a
    // proteger com a fronteira de atendimento — o SELECT já corre em transação
    // somente-leitura no banco de origem.
    "crm_describe_external_data",
    "crm_query_external_data",
  ]);
  return Object.fromEntries(
    Object.entries(tools).map(([name, definition]) => {
      if (reads.has(name) || !definition.execute) return [name, definition];
      const execute = definition.execute;
      return [
        name,
        {
          ...definition,
          execute: async (...args: Parameters<typeof execute>) => {
            await guardServiceEffect();
            return execute(...args);
          },
        },
      ];
    }),
  ) as ToolSet;
}
