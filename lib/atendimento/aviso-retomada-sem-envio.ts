import type { Pool } from "pg";
import type { Logger } from "@/lib/agent-engine/obs/logger";
import { insertInboxItem } from "@/lib/agent-engine/db/repository";
import type { JobRow } from "@/lib/agent-engine/queue/queue";
import { encerrarRetomadaSemNegocio } from "@/lib/atendimento/negocio-da-retomada";

/**
 * A pessoa APROVOU esta retomada (`payload.source = 'reactivation'`): se a
 * mensagem não saiu, ela precisa saber. O turno tem muitos fins silenciosos
 * legítimos (alguém assumiu, agente pausado, veto do envio, atendimento
 * trocado), e nenhum deles falava com quem aprovou.
 *
 * `concluido`: o turno terminou sem erro — vale o que saiu (`send_ledger`) ou o
 * rascunho do agente assistido; turno adiado (na fila ou num cron novo) ainda vai
 * sair. Sem ele, o turno lançou — só avisa se o job
 * foi cancelado de vez (`failed`): reagendado volta sozinho, e o que esgota as
 * tentativas já abre `job_dead` na fila.
 *
 * Contato anonimizado não gera aviso: o texto pede para escrever a quem foi apagado.
 *
 * Nunca lança: o aviso não pode refazer um turno que já terminou. Não toca no
 * job: retomada recusada não é reenviada nem reaberta.
 */
export async function avisarRetomadaSemEnvio(
  pool: Pick<Pool, "query">,
  job: JobRow,
  desfecho: { concluido: boolean },
  log: Pick<Logger, "warn">,
): Promise<void> {
  if (job.kind !== "followup_turn" || job.payload.source !== "reactivation") return;
  try {
    const boundary = job.payload.service_boundary as { conversation_id?: unknown } | null | undefined;
    const conversa = typeof boundary?.conversation_id === "string" ? boundary.conversation_id : null;
    const { rows } = await pool.query<{ nao_saiu: boolean }>(
      desfecho.concluido
        ? `select not exists (
             select 1 from send_ledger l
              where l.organization_id = $1 and l.job_id = $2 and l.status in ('accepted','queued','requested')
           ) and not exists (
             select 1 from ai_reply_drafts d, job_queue j
              where j.organization_id = $1 and j.id = $2
                and d.organization_id = $1 and d.conversation_id::text = j.payload #>> '{service_boundary,conversation_id}'
                and d.status in ('pending','generating')
           ) and not exists (
             select 1 from job_queue j where j.organization_id = $1 and j.id = $2 and j.status = 'pending'
           ) and not exists (
             select 1 from cron_jobs c
              where c.organization_id = $1 and c.contact_id = $3 and c.payload->>'reschedule_of' = $2::text
           ) as nao_saiu`
        : `select exists (
             select 1 from job_queue
              where organization_id = $1 and id = $2 and contact_id = $3 and status = 'failed'
           ) and not exists (
             select 1 from send_ledger l
              where l.organization_id = $1 and l.job_id = $2 and l.status in ('accepted','queued','requested')
           ) as nao_saiu`,
      [job.organization_id, job.id, job.contact_id],
    );
    if (rows[0]?.nao_saiu !== true) return;
    // Vale também para o turno recusado antes de começar (fronteira trocada).
    if (await encerrarRetomadaSemNegocio(pool, job, log)) return;
    const { rows: apagado } = await pool.query(
      `select 1 from contacts where organization_id = $1 and id = $2 and is_anonymized`,
      [job.organization_id, job.contact_id],
    );
    if (apagado.length > 0) return;
    await insertInboxItem(
      pool,
      job.organization_id,
      {
        kind: "job_dead",
        severity: "warn",
        title: "A retomada aprovada não foi enviada",
        body: "A equipe aprovou retomar o contato com este cliente, mas a IA não enviou a mensagem. Abra a conversa e escreva você ao cliente.",
        refKind: conversa ? "conversation" : "job_queue",
        refId: conversa ?? job.id,
        contactId: job.contact_id,
      },
      "kind_e_ref",
    );
  } catch (error) {
    log.warn("aviso de retomada sem envio não entrou na Central", {
      job_id: job.id,
      organization_id: job.organization_id,
      error: (error instanceof Error ? error.message : String(error)).slice(0, 200),
    });
  }
}
