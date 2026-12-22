import type { Pool } from "pg";

import type { Logger } from "@/lib/agent-engine/obs/logger";
import type { JobRow } from "@/lib/agent-engine/queue/queue";
import { buildLeadActivityRow } from "@/lib/leads/activity-emitter";
import type { ActivityType } from "@/lib/leads/activity-vocabulary";

export const ATIVIDADE_RETOMADA_NAO_ENVIADA = "reactivation_not_sent" satisfies ActivityType;
/** Canônico em português: quem traduz é a leitura (`t(item.reason)`). */
export const MOTIVO_RETOMADA_NAO_ENVIADA = "Retomada não enviada: o negócio fechou ou mudou de contato.";

/**
 * Entre a aprovação e o turno passam horas (janela de envio). Se o negócio da
 * proposta fechou, foi excluído (a proposta some junto) ou passou a outro contato,
 * o motivo da mensagem acabou: não é falha, então ninguém é alarmado. O que
 * aconteceu fica escrito no próprio negócio, uma vez por trabalho; o excluído não
 * tem onde escrever.
 *
 * `false` para qualquer job que não seja uma retomada aprovada, e para a antiga,
 * sem `proposal_id`: ali não há negócio a conferir.
 */
export async function encerrarRetomadaSemNegocio(
  pool: Pick<Pool, "query">,
  job: JobRow,
  log: Pick<Logger, "warn">,
): Promise<boolean> {
  if (job.kind !== "followup_turn" || job.payload.source !== "reactivation") return false;
  const proposta = job.payload.proposal_id;
  if (typeof proposta !== "string") return false;
  const { rows } = await pool.query<{ lead_id: string; segue_aberto: boolean }>(
    `select l.id as lead_id, (l.status = 'open' and l.contact_id is not distinct from $3) as segue_aberto
       from crm_lead_reactivations r
       join crm_leads l on l.id = r.lead_id and l.organization_id = r.organization_id
      where r.organization_id = $1 and r.id::text = $2`,
    [job.organization_id, proposta, job.contact_id],
  );
  const negocio = rows[0];
  if (negocio?.segue_aberto) return false;
  if (negocio) {
    try {
      await registrar(pool, job, negocio.lead_id, proposta);
    } catch (error) {
      // O registro não pode refazer um turno que já se decidiu não fazer.
      log.warn("retomada encerrada sem o registro no negócio", {
        job_id: job.id,
        organization_id: job.organization_id,
        error: (error instanceof Error ? error.message : String(error)).slice(0, 200),
      });
    }
  }
  return true;
}

async function registrar(pool: Pick<Pool, "query">, job: JobRow, leadId: string, proposta: string): Promise<void> {
  const linha = buildLeadActivityRow({
    organizationId: job.organization_id,
    leadId,
    contactId: job.contact_id,
    type: ATIVIDADE_RETOMADA_NAO_ENVIADA,
    sourceModule: "agent_engine",
    sourceId: job.id,
    actor: { type: "webhook_source", id: "agent_engine" },
    reason: MOTIVO_RETOMADA_NAO_ENVIADA,
    payload: { proposal_id: proposta },
  });
  await pool.query(
    `insert into crm_lead_activities
       (organization_id, lead_id, contact_id, type, source_module, source_id, actor_kind, reason, payload)
     select $1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::uuid, $7::text, $8::text, $9::jsonb
      where not exists (
        select 1 from crm_lead_activities
         where organization_id = $1::uuid and lead_id = $2::uuid and type = $4::text and source_id = $6::uuid)`,
    [
      linha.organization_id,
      linha.lead_id,
      linha.contact_id,
      linha.type,
      linha.source_module,
      linha.source_id,
      linha.actor_kind,
      linha.reason,
      JSON.stringify(linha.payload),
    ],
  );
}
