/**
 * LINK DO COMPROMISSO CUJA MENSAGEM FICOU NA FILA SEM MARCA DE ESPERA.
 *
 * O processo caiu entre gravar a mensagem e marcar `sent`: ela pode ter saído, e
 * nenhum replay a manda. O job `transactional_delivery` voltava para a fila de
 * minuto em minuto, para sempre. Passado o limite, a mensagem e a entrega viram
 * falha, a Central recebe UM aviso e o job termina. Nada é reenviado sozinho.
 *
 * Handler, funções e gatilhos são os reais; o dublê é o canal, que conta os envios
 * e, como o real, devolve `queued` para a linha que ele não pode levar.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createMeetDeliveryHandler } from "@/lib/agent-engine/agent/meet-delivery";
import type { JobRow } from "@/lib/agent-engine/queue/queue";
import { criarOrigemDeFollowup } from "./followup-service-origin";
import { GOV_AGENT_A, seedGov } from "./gov-helpers";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 6,
});
beforeAll(() => seedGov());
afterAll(() => pool.end());

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => log } as never;
const q = async (texto: string, args: unknown[] = []) => (await pool.query(texto, args)).rows;

/** Um compromisso com link pronto, entrega autorizada e a mensagem já na fila do canal. */
async function cenario(mensagem: { minutosParada: number; metadata: Record<string, unknown> }) {
  const org = randomUUID();
  const contato = randomUUID();
  const compromisso = randomUUID();
  const mensagemId = randomUUID();
  await q("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Meet','Meet')", [org]);
  await q("insert into user_organizations(organization_id,user_id,role,accepted_at) values($1,$2,'agent',now())", [org, GOV_AGENT_A]);
  await q("insert into contacts(id,organization_id,name,phone_number,ai_authorized_at) values($1,$2,'Contato','+5511999990000',now())", [contato, org]);
  const conversa = (await criarOrigemDeFollowup(pool, org, contato)).conversation_id;
  await q("update conversations set assignee_kind='ai',bot_silenced_until=null where id=$1", [conversa]);
  const canal = (await q("select channel_session_id c from conversations where id=$1", [conversa]))[0].c;
  await q(
    "insert into channel_knobs(organization_id,channel_session_id,throttle_ms,jitter_max_ms,window_start_hour,window_end_hour) values($1,$2,0,0,0,24)",
    [org, canal],
  );
  await q(
    "insert into calendar_appointments(id,organization_id,contact_id,conversation_id,owner_user_id,title,starts_at,ends_at,status,location_kind) values($1,$2,$3,$4,$5,'Visita',now()+interval '4 days',now()+interval '4 days 1 hour','confirmed','in_person')",
    [compromisso, org, contato, conversa, GOV_AGENT_A],
  );

  /** O clique de quem é dono da agenda, pela função da tela. */
  const autorizar = async () => {
    const a = (await q("select revision::text,meeting_request_id from calendar_appointments where id=$1", [compromisso]))[0];
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role authenticated");
      await c.query("select set_config('request.jwt.claims',$1,true)", [
        JSON.stringify({ sub: GOV_AGENT_A, role: "authenticated", aal: "aal1" }),
      ]);
      await c.query("select fn_meet_action($1,$2,$3,$4,'deliver',$5)", [org, compromisso, a.revision, a.meeting_request_id, conversa]);
      await c.query("commit");
    } finally {
      c.release();
    }
    return (await q("select meeting_delivery_job_id id from calendar_appointments where id=$1", [compromisso]))[0].id as string;
  };
  const reclamar = async (id: string) =>
    (
      await q(
        "update job_queue set status='running',locked_by='w',locked_at=clock_timestamp(),attempts=attempts+1 where id=$1 returning *,locked_at::text claim_acquired_at",
        [id],
      )
    )[0] as JobRow;

  const jobId = await autorizar();
  await q("insert into send_ledger(id,organization_id,contact_id,job_id,seq,body_hash,status) values($1,$2,$3,$4,1,'h','requested')", [
    mensagemId, org, contato, jobId,
  ]);
  // Sem gatilho: `updated_at` é renovado por ele, e é a idade que se mede.
  await pool.query(`set local session_replication_role=replica;
    insert into messages(id,organization_id,contact_id,conversation_id,channel_session_id,direction,type,body,status,sent_via,metadata,created_at,sent_at,updated_at)
    select '${mensagemId}','${org}','${contato}','${conversa}','${canal}','outbound','text','Olá','queued','ai','${JSON.stringify(mensagem.metadata)}'::jsonb,i,i,i
      from (select now() - interval '${mensagem.minutosParada} minutes' i) x;`);

  const send = vi.fn(async () => ({ kind: "queued" as const, idempotencyKey: mensagemId, crmMessageId: mensagemId }));
  const rodar = (job: JobRow) =>
    createMeetDeliveryHandler({ crmCfg: {} as never, log, sleep: async () => {}, channel: () => ({ send }) as never })(job, pool);
  const estado = async () => ({
    mensagem: (await q("select status,error_code from messages where id=$1", [mensagemId]))[0],
    job: (await q("select status from job_queue where id=$1", [jobId]))[0].status,
    entrega: (await q("select meeting_delivery->>'state' s from calendar_appointments where id=$1", [compromisso]))[0].s,
    avisos: await q("select kind,ref_kind,ref_id,status from agent_inbox_items where organization_id=$1", [org]),
  });
  return { jobId, compromisso, autorizar, reclamar, rodar, estado, send };
}

describe("entrega do compromisso parada sem confirmação", () => {
  it("passado o limite: nada sai, a entrega falha com um aviso e o job termina", async () => {
    const c = await cenario({ minutosParada: 11, metadata: {} });
    const job = await c.reclamar(c.jobId);
    await c.rodar(job);
    const fim = await c.estado();
    expect(c.send).not.toHaveBeenCalled();
    expect(fim).toEqual({
      mensagem: { status: "failed", error_code: "send_timeout" },
      job: "failed",
      entrega: "failed",
      avisos: [{ kind: "other", ref_kind: "appointment", ref_id: c.compromisso, status: "open" }],
    });

    // Segunda passada do mesmo job: sem efeito.
    await c.rodar(job);
    expect(c.send).not.toHaveBeenCalled();
    expect(await c.estado()).toEqual(fim);

    // O que o aviso pede funciona: a nova autorização nasce em OUTRO job, que chega ao canal.
    const novo = await c.autorizar();
    expect(novo).not.toBe(c.jobId);
    await c.rodar(await c.reclamar(novo));
    expect(c.send).toHaveBeenCalledTimes(1);
  });

  it("a mensagem já tinha virado falha e o fecho do job se perdeu: a volta do job encerra, sem reenviar", async () => {
    const c = await cenario({ minutosParada: 11, metadata: {} });
    await q("update messages set status='failed',error_code='send_timeout' where id=(select id from send_ledger where job_id=$1)", [c.jobId]);
    await c.rodar(await c.reclamar(c.jobId));
    expect(c.send).not.toHaveBeenCalled();
    expect(await c.estado()).toMatchObject({ job: "failed", entrega: "failed", avisos: [{ ref_kind: "appointment" }] });
    const novo = await c.autorizar();
    await c.rodar(await c.reclamar(novo));
    expect(c.send).toHaveBeenCalledTimes(1);
  });

  it("job morto com a entrega ainda na fila: o clique o reabre e ele encerra sem reenviar; o clique seguinte envia", async () => {
    const c = await cenario({ minutosParada: 11, metadata: {} });
    await q("update messages set status='failed',error_code='send_timeout' where id=(select id from send_ledger where job_id=$1)", [c.jobId]);
    await q("update job_queue set status='dead' where id=$1", [c.jobId]);
    expect(await c.autorizar()).toBe(c.jobId);
    await c.rodar(await c.reclamar(c.jobId));
    expect(c.send).not.toHaveBeenCalled();
    expect(await c.estado()).toMatchObject({ entrega: "failed", avisos: [{ ref_kind: "appointment" }] });
    const novo = await c.autorizar();
    expect(novo).not.toBe(c.jobId);
    await c.rodar(await c.reclamar(novo));
    expect(c.send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["recém-enfileirada", { minutosParada: 1, metadata: {} }],
    ["com marca de espera (canal parado ou fora da janela)", { minutosParada: 60, metadata: { queued_reason: "channel_session_not_working" } }],
    ["adiada pela agenda", { minutosParada: 60, metadata: { adiado_sem_envio: true } }],
  ])("controle, %s: segue na fila, sem aviso", async (_nome, mensagem) => {
    const c = await cenario(mensagem);
    await c.rodar(await c.reclamar(c.jobId));
    expect(c.send).toHaveBeenCalledTimes(1);
    expect(await c.estado()).toMatchObject({ mensagem: { status: "queued" }, job: "pending", entrega: "queued", avisos: [] });
  });
});
