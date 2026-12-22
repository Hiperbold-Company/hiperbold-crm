/**
 * RESPOSTA APROVADA CUJA MENSAGEM FICOU NA FILA SEM MARCA DE ESPERA.
 *
 * Linha `queued` sem marca pode ter saído: nenhum replay a manda, e o job
 * `approved_reply` voltava para a fila de minuto em minuto, para sempre, com o
 * rascunho preso em "enviando". Passado o limite, a mensagem vira falha com
 * aviso na Central e o job termina. Nada é reenviado.
 *
 * Handler, funções e gatilhos são os reais; o dublê é o canal.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createApprovedReplyHandler } from "@/lib/agent-engine/agent/approved-reply";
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

/** Uma sugestão aprovada, com o job reclamado e a mensagem já na fila do canal. */
async function cenario(mensagem: { minutosParada: number; metadata: Record<string, unknown> }) {
  const org = randomUUID();
  const contato = randomUUID();
  const agente = randomUUID();
  const versao = randomUUID();
  const mensagemId = randomUUID();
  const q = async (texto: string, args: unknown[] = []) => (await pool.query(texto, args)).rows;
  await q("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Fila','Fila')", [org]);
  await q("insert into user_organizations(organization_id,user_id,role,accepted_at) values($1,$2,'agent',now())", [org, GOV_AGENT_A]);
  await q("insert into contacts(id,organization_id,name,phone_number) values($1,$2,'Contato','+5511999990000')", [contato, org]);
  const conversa = (await criarOrigemDeFollowup(pool, org, contato)).conversation_id;
  await q("update conversations set assigned_to_user_id=$1 where id=$2", [GOV_AGENT_A, conversa]);
  const canal = (await q("select channel_session_id c from conversations where id=$1", [conversa]))[0].c;
  await q(
    "insert into channel_knobs(channel_session_id,organization_id,timezone,window_start_hour,window_end_hour) values($1,$2,'UTC',0,24)",
    [canal, org],
  );
  await q("insert into ai_agents(id,organization_id,name,system_prompt,operation_mode) values($1,$2,'Assistente','Ajude.','assisted')", [agente, org]);
  await q(
    "insert into ai_agent_versions(id,organization_id,agent_id,version_number,system_prompt,provider,model,channel_session_id,status) values($1,$2,$3,1,'Ajude.','anthropic','test-model',$4,'published')",
    [versao, org, agente, canal],
  );
  await q("update ai_agents set published_version_id=$1 where id=$2", [versao, agente]);
  const rascunho = (await q("select * from fn_reply_begin($1,$2,$3,$4,$5)", [org, conversa, agente, versao, randomUUID()]))[0];
  await q("update ai_reply_drafts set status='pending',original_body='Olá',edited_body='Olá' where id=$1", [rascunho.id]);

  const c = await pool.connect();
  let jobId: string;
  try {
    await c.query("begin");
    await c.query("set local role authenticated");
    await c.query("select set_config('request.jwt.claims',$1,true)", [
      JSON.stringify({ sub: GOV_AGENT_A, role: "authenticated", aal: "aal1" }),
    ]);
    jobId = (await c.query("select fn_reply_action($1,$2,$3,'approve',$4,null) job", [org, rascunho.id, String(rascunho.revision), "Olá"])).rows[0].job;
    await c.query("commit");
  } finally {
    c.release();
  }
  await q("update job_queue set status='running',locked_by='w',locked_at=now(),attempts=1 where id=$1", [jobId]);
  await q("insert into send_ledger(id,organization_id,contact_id,job_id,seq,body_hash,status) values($1,$2,$3,$4,1,'h','queued')", [
    mensagemId, org, contato, jobId,
  ]);
  // Sem gatilho: `updated_at` é renovado por ele, e é a idade que se mede.
  await pool.query(`set local session_replication_role=replica;
    insert into messages(id,organization_id,contact_id,conversation_id,channel_session_id,direction,type,body,status,sent_via,metadata,created_at,sent_at,updated_at)
    select '${mensagemId}','${org}','${contato}','${conversa}','${canal}','outbound','text','Olá','queued','ai','${JSON.stringify(mensagem.metadata)}'::jsonb,i,i,i
      from (select now() - interval '${mensagem.minutosParada} minutes' i) x;`);

  const job = (await q("select *,locked_at::text claim_acquired_at from job_queue where id=$1", [jobId]))[0] as JobRow;
  const send = vi.fn(async () => ({ kind: "queued" as const, idempotencyKey: mensagemId, crmMessageId: mensagemId }));
  const rodar = () =>
    createApprovedReplyHandler({ crmCfg: {} as never, log, sleep: async () => {}, channel: () => ({ send }) as never })(
      job,
      pool,
    );
  const estado = async () => ({
    mensagem: (await q("select status,error_code from messages where id=$1", [mensagemId]))[0],
    job: (await q("select status from job_queue where id=$1", [jobId]))[0].status,
    rascunho: (await q("select status from ai_reply_drafts where id=$1", [rascunho.id]))[0].status,
    avisos: Number((await q("select count(*) n from agent_inbox_items where organization_id=$1 and kind='message_send_stuck'", [org]))[0].n),
  });
  return { rodar, estado, send, mensagemId };
}

describe("resposta aprovada parada sem confirmação", () => {
  it("passado o limite: a mensagem falha, o job termina e a Central recebe um aviso", async () => {
    const c = await cenario({ minutosParada: 11, metadata: {} });
    await c.rodar();
    const fim = await c.estado();
    expect(fim).toMatchObject({ mensagem: { status: "failed", error_code: "send_timeout" }, avisos: 1 });
    expect(["pending", "running"]).not.toContain(fim.job);
    expect(fim.rascunho).toBe("failed");
  });

  it("a mensagem já tinha virado falha e o fecho do job se perdeu: a volta do job encerra, sem reenviar", async () => {
    const c = await cenario({ minutosParada: 11, metadata: {} });
    await pool.query("update messages set status='failed',error_code='send_timeout' where id=$1", [c.mensagemId]);
    await c.rodar();
    expect(c.send).not.toHaveBeenCalled();
    expect(await c.estado()).toMatchObject({ job: "failed", rascunho: "failed", avisos: 1 });
  });

  it.each([
    ["recém-enfileirada", { minutosParada: 1, metadata: {} }],
    ["com marca de espera (o vigia a envia)", { minutosParada: 60, metadata: { queued_reason: "channel_session_not_working" } }],
  ])("controle, %s: segue na fila, sem aviso", async (_nome, mensagem) => {
    const c = await cenario(mensagem);
    await c.rodar();
    expect(c.send).toHaveBeenCalled();
    expect(await c.estado()).toMatchObject({ mensagem: { status: "queued" }, job: "pending", avisos: 0 });
  });
});
