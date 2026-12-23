import type { Logger } from "@/lib/agent-engine/obs/logger";
import type { JobRow, Queryable } from "@/lib/agent-engine/queue/queue";
import { buildLeadActivityRow } from "@/lib/leads/activity-emitter";
import type { ActivityType } from "@/lib/leads/activity-vocabulary";
import { MARCA_DE_ADIAMENTO, MARCA_DE_ESPERA, MARCA_DE_VETO } from "@/lib/messaging/linha-em-espera";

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
  rascunho: { id: string; status: string; generation_token: string },
): Promise<void> {
  if (job.kind !== "followup_turn" || job.payload.source !== "reactivation") return;
  if (rascunho.status !== "pending" && rascunho.status !== "generating") return;
  await db.query(
    `update job_queue set payload = payload || jsonb_build_object('reply_draft_id', $3::text, 'reply_draft_token', $4::text)
      where organization_id = $1 and id = $2`,
    [job.organization_id, job.id, rascunho.id, rascunho.generation_token],
  );
}

/**
 * Esta retomada é quem ESCREVE a geração `token` do rascunho. Gravado antes de a IA
 * escrever: o rascunho é a mesma linha depois de rejeitado, e só o token diz de quem é
 * o texto que está nela agora.
 */
export async function anotarAutoriaDaRetomada(
  db: Queryable,
  job: Pick<JobRow, "id" | "organization_id">,
  token: string,
): Promise<void> {
  await db.query(
    `update job_queue set payload = payload || jsonb_build_object('reply_draft_autoria', $3::text)
      where organization_id = $1 and id = $2`,
    [job.organization_id, job.id, token],
  );
}

export type RetomadaDeOrigem = Pick<JobRow, "id" | "organization_id" | "contact_id" | "kind" | "payload">;

/**
 * A sugestão foi escrita por uma retomada e nenhum negócio dela a justifica mais?
 * Devolve as retomadas encerradas; vazio = pode sair.
 *
 * Só contam as ligadas à geração ATUAL do rascunho (`generation_token`): a que a
 * escreveu e as que entregam a mesma sugestão, e aí um negócio aberto basta. Sem autora
 * entre elas, é uma resposta comum que já esperava na conversa.
 */
export async function retomadasEncerradasDaSugestao(
  db: Queryable,
  sugestao: { organizationId: string; draftId: string },
): Promise<RetomadaDeOrigem[]> {
  const { rows } = await db.query<RetomadaDeOrigem & { escreveu: boolean }>(
    `select r.id, r.organization_id, r.contact_id, r.kind, r.payload,
            (r.payload->>'reply_draft_autoria' is not distinct from d.generation_token::text) as escreveu
       from ai_reply_drafts d
       join job_queue r on r.organization_id = d.organization_id and r.contact_id = d.contact_id
        and r.kind = 'followup_turn' and r.payload->>'source' = 'reactivation'
        and d.generation_token::text in (r.payload->>'reply_draft_autoria', r.payload->>'reply_draft_token')
      where d.organization_id = $1 and d.id::text = $2`,
    [sugestao.organizationId, sugestao.draftId],
  );
  if (!rows.some((r) => r.escreveu)) return [];
  for (const retomada of rows) {
    if ((await retomadaSemNegocio(db, retomada)) === null) return [];
  }
  return rows;
}

/** A linha que espera a conexão ou foi parada antes do canal: nada dela saiu (`linha-em-espera.ts`). */
const SQL_RETIDA = `(m.status = 'queued' and m.external_id is null and (m.metadata->>'${MARCA_DE_ESPERA}' is not null
  or m.metadata->>'${MARCA_DE_ADIAMENTO}' is not null or m.metadata->>'${MARCA_DE_VETO}' is not null))`;

/**
 * O trabalho já falou com o cliente? Vale o recibo, nunca o `seq`. Retida não falou; sem
 * marca de espera, a linha está em voo ou saiu sem registro, e conta. `requested` sem
 * mensagem é a síntese de voz ou uma tentativa que morreu antes. `exceto` é a linha que o
 * vigia acabou de travar: sem a marca, ela pareceria em voo.
 */
async function jaFalou(db: Queryable, organizationId: string, jobId: string, exceto?: string): Promise<boolean> {
  const { rows } = await db.query(
    `select 1 from send_ledger l
       left join messages m on m.organization_id = l.organization_id and m.id = coalesce(l.crm_message_id, l.id)
      where l.organization_id = $1 and l.job_id = $2 and l.id is distinct from $3::uuid
        and (l.status = 'accepted'
          or (l.status in ('queued', 'requested') and m.status <> 'failed' and not ${SQL_RETIDA}))
      limit 1`,
    [organizationId, jobId, exceto ?? null],
  );
  return rows.length > 0;
}

/**
 * O envio deste trabalho perdeu o negócio que o justificava e nada dele saiu? Vale para a
 * retomada automática e para a sugestão aprovada; qualquer outro trabalho é `false`.
 * Depois que uma parte saiu, cortar deixaria a conversa pela metade.
 */
export async function envioPerdeuONegocio(
  db: Queryable,
  job: RetomadaDeOrigem,
  exceto?: string,
): Promise<boolean> {
  const encerrada =
    job.kind === "approved_reply"
      ? typeof job.payload.draft_id === "string" &&
        (
          await retomadasEncerradasDaSugestao(db, {
            organizationId: job.organization_id,
            draftId: job.payload.draft_id,
          })
        ).length > 0
      : (await retomadaSemNegocio(db, job)) !== null;
  return encerrada && !(await jaFalou(db, job.organization_id, job.id, exceto));
}

/** Encerra as linhas retidas do trabalho e os recibos delas: o vigia do canal as mandaria depois. */
export async function encerrarRetidas(db: Queryable, organizationId: string, jobId: string): Promise<void> {
  await db.query(
    `with presas as (
       update messages m set status = 'failed', error_code = $3, error_message = $4
         from send_ledger l
        where l.organization_id = $1 and l.job_id = $2
          and m.organization_id = l.organization_id and m.id = coalesce(l.crm_message_id, l.id) and ${SQL_RETIDA}
       returning l.id
     )
     update send_ledger l set status = 'failed', last_error = $3, updated_at = now()
       from presas p where l.organization_id = $1 and l.id = p.id`,
    [organizationId, jobId, MOTIVO_RETOMADA_SEM_NEGOCIO, MOTIVO_RETOMADA_NAO_ENVIADA],
  );
}

/** O histórico de cada negócio conta por que a sugestão não saiu, com o registro do envio direto. */
export async function registrarSugestaoEncerrada(
  db: Queryable,
  encerradas: RetomadaDeOrigem[],
  log: Pick<Logger, "warn">,
): Promise<void> {
  for (const retomada of encerradas) await encerrarRetomadaSemNegocio(db, retomada, log);
}

/**
 * O vigia do canal travou esta mensagem, que esperava a conexão. Se ela é de uma retomada
 * que perdeu o negócio, encerra a linha e registra o motivo: `true` = não envie. O trabalho
 * da sugestão aprovada se encerra sozinho na próxima volta dele, que cai na mesma recusa.
 */
export async function encerrarMensagemRetidaSemNegocio(
  db: Queryable,
  mensagemId: string,
  job: RetomadaDeOrigem,
  log: Pick<Logger, "warn">,
): Promise<boolean> {
  if (!(await envioPerdeuONegocio(db, job, mensagemId))) return false;
  await db.query(
    `with linha as (
       update messages set status = 'failed', error_code = $3, error_message = $4
        where organization_id = $1 and id = $2 and status = 'queued' returning id
     )
     update send_ledger l set status = 'failed', last_error = $3, updated_at = now()
       from linha where l.organization_id = $1 and l.id = linha.id`,
    [job.organization_id, mensagemId, MOTIVO_RETOMADA_SEM_NEGOCIO, MOTIVO_RETOMADA_NAO_ENVIADA],
  );
  if (job.kind === "approved_reply") {
    const sugestao = { organizationId: job.organization_id, draftId: String(job.payload.draft_id) };
    await registrarSugestaoEncerrada(db, await retomadasEncerradasDaSugestao(db, sugestao), log);
  } else {
    await encerrarRetomadaSemNegocio(db, job, log);
  }
  return true;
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
 *
 * Se uma parte já saiu, nada se registra ("não enviada" seria falso) e o que está retido
 * segue: é o resto de uma conversa começada.
 */
export async function encerrarRetomadaSemNegocio(
  pool: Queryable,
  job: RetomadaDeOrigem,
  log: Pick<Logger, "warn">,
): Promise<boolean> {
  const semNegocio = await retomadaSemNegocio(pool, job);
  if (semNegocio === null) return false;
  if (await jaFalou(pool, job.organization_id, job.id)) return true;
  await encerrarRetidas(pool, job.organization_id, job.id);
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
