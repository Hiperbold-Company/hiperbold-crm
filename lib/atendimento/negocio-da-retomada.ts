import type { Pool } from "pg";

import type { JobRow } from "@/lib/agent-engine/queue/queue";

/**
 * Entre a aprovação e o turno passam horas (janela de envio). Se o negócio da
 * proposta fechou, foi excluído (a proposta some junto) ou passou a outro contato,
 * o motivo da mensagem acabou: não é falha, então ninguém é alarmado.
 *
 * `false` para qualquer job que não seja uma retomada aprovada, e para a antiga,
 * sem `proposal_id`: ali não há negócio a conferir.
 */
export async function retomadaPerdeuONegocio(pool: Pick<Pool, "query">, job: JobRow): Promise<boolean> {
  if (job.kind !== "followup_turn" || job.payload.source !== "reactivation") return false;
  const proposta = job.payload.proposal_id;
  if (typeof proposta !== "string") return false;
  const { rows } = await pool.query(
    `select 1 from crm_lead_reactivations r
       join crm_leads l on l.id = r.lead_id and l.organization_id = r.organization_id
      where r.organization_id = $1 and r.id::text = $2 and l.contact_id = $3 and l.status = 'open'`,
    [job.organization_id, proposta, job.contact_id],
  );
  return rows.length === 0;
}
