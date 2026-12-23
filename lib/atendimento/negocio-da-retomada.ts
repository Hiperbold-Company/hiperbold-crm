import type { Logger } from "@/lib/agent-engine/obs/logger";
import type { JobRow, Queryable } from "@/lib/agent-engine/queue/queue";
import { buildLeadActivityRow } from "@/lib/leads/activity-emitter";
import type { ActivityType } from "@/lib/leads/activity-vocabulary";

export const ATIVIDADE_RETOMADA_NAO_ENVIADA = "reactivation_not_sent" satisfies ActivityType;
/** Canônico em português: quem traduz é a leitura (`t(item.reason)`). */
export const MOTIVO_RETOMADA_NAO_ENVIADA = "Retomada não enviada: o negócio fechou ou mudou de contato.";
/** O `reason` do `unavailable` quando a borda de envio acha o negócio já fechado, e o `error_code` da sugestão. */
export const MOTIVO_RETOMADA_SEM_NEGOCIO = "retomada_sem_negocio";

type JobDaRetomada = Pick<JobRow, "organization_id" | "contact_id" | "kind" | "payload">;

/**
 * O negócio da proposta deixou de justificar a mensagem? `null` = não (ou o job
 * não é uma retomada com proposta). `leadId` nulo = o negócio foi excluído.
 * Só lê: vale antes de a IA escrever e de novo na hora do envio (`sendTurnMessage`).
 */
export async function retomadaSemNegocio(
  db: Queryable,
  job: JobDaRetomada,
): Promise<{ proposta: string; leadId: string | null } | null> {
  if (job.kind !== "followup_turn" || job.payload.source !== "reactivation") return null;
  const proposta = job.payload.proposal_id;
  if (typeof proposta !== "string") return null;
  const { rows } = await db.query<{ lead_id: string; segue_aberto: boolean }>(
    `select l.id as lead_id, (l.status = 'open' and l.contact_id is not distinct from $3) as segue_aberto
       from crm_lead_reactivations r
       join crm_leads l on l.id = r.lead_id and l.organization_id = r.organization_id
      where r.organization_id = $1 and r.id::text = $2`,
    [job.organization_id, proposta, job.contact_id],
  );
  const negocio = rows[0];
  if (negocio?.segue_aberto) return null;
  return { proposta, leadId: negocio?.lead_id ?? null };
}

/**
 * Agente assistido: a retomada vira uma sugestão, e quem a envia é outro trabalho
 * (`approved_reply`), que só conhece o rascunho. O id dele fica no trabalho da
 * retomada para `agendarRetomada` contar a sugestão aprovada nas 24 h. Vale também
 * para o rascunho que já esperava na conversa: é ele que a retomada entrega.
 *
 * O já decidido não é desta retomada: `fn_reply_begin` devolve o rascunho da mesma
 * revisão ainda que aprovado ou enviado, e uma resposta comum contaria. Nesse caso o
 * vínculo que uma tentativa anterior gravou fica como está.
 */
export async function anotarRascunhoDaRetomada(
  db: Queryable,
  job: Pick<JobRow, "id" | "organization_id" | "kind" | "payload">,
  rascunho: { id: string; status: string },
): Promise<void> {
  if (job.kind !== "followup_turn" || job.payload.source !== "reactivation") return;
  if (rascunho.status !== "pending" && rascunho.status !== "generating") return;
  await db.query(
    `update job_queue set payload = payload || jsonb_build_object('reply_draft_id', $3::text)
      where organization_id = $1 and id = $2`,
    [job.organization_id, job.id, rascunho.id],
  );
}

type RetomadaDeOrigem = Pick<JobRow, "id" | "organization_id" | "contact_id" | "kind" | "payload">;

/**
 * A sugestão foi escrita por uma retomada e nenhum negócio dela a justifica mais?
 * Devolve as retomadas encerradas; vazio = pode sair.
 *
 * Quem escreveu é o `generation_token` (na retomada, o id do trabalho): só o vínculo
 * `reply_draft_id` pegaria também a resposta comum que já esperava na conversa. As
 * outras retomadas que entregam a mesma sugestão contam: um negócio aberto basta.
 */
export async function retomadasEncerradasDaSugestao(
  db: Queryable,
  sugestao: { organizationId: string; draftId: string },
): Promise<RetomadaDeOrigem[]> {
  const { rows } = await db.query<RetomadaDeOrigem & { escreveu: boolean }>(
    `select r.id, r.organization_id, r.contact_id, r.kind, r.payload, (r.id = d.generation_token) as escreveu
       from ai_reply_drafts d
       join job_queue r on r.organization_id = d.organization_id and r.contact_id = d.contact_id
        and r.kind = 'followup_turn' and r.payload->>'source' = 'reactivation'
        and (r.id = d.generation_token or r.payload->>'reply_draft_id' = d.id::text)
      where d.organization_id = $1 and d.id::text = $2`,
    [sugestao.organizationId, sugestao.draftId],
  );
  if (!rows.some((r) => r.escreveu)) return [];
  for (const retomada of rows) {
    if ((await retomadaSemNegocio(db, retomada)) === null) return [];
  }
  return rows;
}

/** Escreve em cada negócio por que a sugestão não saiu, com o mesmo registro do envio direto. */
export async function encerrarSugestaoSemNegocio(
  db: Queryable,
  sugestao: { organizationId: string; draftId: string },
  log: Pick<Logger, "warn">,
): Promise<boolean> {
  const encerradas = await retomadasEncerradasDaSugestao(db, sugestao);
  for (const retomada of encerradas) await encerrarRetomadaSemNegocio(db, retomada, log);
  return encerradas.length > 0;
}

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
  pool: Queryable,
  job: RetomadaDeOrigem,
  log: Pick<Logger, "warn">,
): Promise<boolean> {
  const semNegocio = await retomadaSemNegocio(pool, job);
  if (semNegocio === null) return false;
  if (semNegocio.leadId !== null) {
    try {
      await registrar(pool, job, semNegocio.leadId, semNegocio.proposta);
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

async function registrar(pool: Queryable, job: RetomadaDeOrigem, leadId: string, proposta: string): Promise<void> {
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
