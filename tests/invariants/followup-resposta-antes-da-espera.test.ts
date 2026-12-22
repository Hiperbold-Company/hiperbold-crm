/**
 * A RESPOSTA QUE CHEGA ENTRE O ENVIO E A ESPERA.
 *
 * O fluxo pergunta (bloco de mensagem) e espera a resposta (`match_reply`). Entre
 * a mensagem sair e a espera estacionar passam o fim do turno, a condição no meio
 * e o tique do relógio. Quem responde nesse intervalo escreveu ANTES de
 * `followup_enrollments.updated_at`, o piso da espera: a resposta não acordava
 * nada e o fluxo saía por "sem resposta". O piso é o instante do envio.
 *
 * Motor, ponte, funções e gatilhos são os de produção; só o adaptador da
 * reatividade fala `pg` (não há PostgREST aqui).
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import type { EventRow } from "@/lib/event-log/dispatcher";
import { runFollowupTick, type FollowupJobRequest } from "@/lib/followup/engine";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import {
  applyReactivityEvent,
  createSupabaseReactivityClient,
  LIVE_STATUSES,
  type ReactivityAdminClient,
} from "@/lib/followup/reactivity";
import { completeTurnForEnrollment, createPgAdminClient } from "@/lib/followup/turn-bridge";
import { isolarFixtureDeFollowup } from "./followup-isolamento";
import { relogioAncoradoNoBanco } from "./followup-relogio";
import { criarOrigemDeFollowup } from "./followup-service-origin";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});
afterAll(() => pool.end());
beforeEach(() => isolarFixtureDeFollowup(pool));

const q = async (texto: string, args: unknown[] = []) => (await pool.query(texto, args)).rows;
const agora = async () => new Date((await q("select clock_timestamp() t"))[0].t);
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `respostaDesde` é o de produção; a consulta dele vai ao banco por este tradutor. */
const { respostaDesde } = createSupabaseReactivityClient({
  from: (tabela: string) => {
    const filtros: string[] = [];
    const params: unknown[] = [];
    let resto = "";
    const c = {
      select: () => c,
      eq: (col: string, v: unknown) => (filtros.push(`${col} = $${params.push(v)}`), c),
      order: (col: string, o: { ascending: boolean }) => ((resto += ` order by ${col} ${o.ascending ? "asc" : "desc"}`), c),
      limit: (n: number) => ((resto += ` limit ${n}`), c),
      maybeSingle: async () => ({
        data: (await q(`select * from public.${tabela} where ${filtros.join(" and ")}${resto}`, params))[0] ?? null,
        error: null,
      }),
    };
    return c;
  },
} as never);

const reatividade: ReactivityAdminClient = {
  loadConversationContactId: async () => null,
  loadContactBlocked: async () => false,
  respostaDesde,
  async loadLiveEnrollmentsForContact(orgId, contactId, statuses = LIVE_STATUSES) {
    const linhas = await q(
      `select e.id, e.status, e.current_node_id, e.steps_taken, e.pointer_id, e.updated_at, p.handoff_policy, p.trigger_config
         from followup_enrollments e join followup_flow_pointers p on p.id = e.pointer_id
        where e.organization_id = $1 and e.contact_id = $2 and e.status = any($3)`,
      [orgId, contactId, statuses],
    );
    return linhas.map((r) => ({ ...r, updated_at: new Date(r.updated_at).toISOString() }));
  },
  async insertEnrollmentEvent(e) {
    const { rowCount } = await pool.query(
      `insert into followup_enrollment_events (organization_id, enrollment_id, node_id, event_type, payload, idempotency_key)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (enrollment_id, idempotency_key) where idempotency_key is not null do nothing`,
      [e.organization_id, e.enrollment_id, e.node_id, e.event_type, e.payload, e.idempotency_key],
    );
    return { inserted: rowCount === 1 };
  },
  async updateEnrollment(id, orgId, patch) {
    const campos = Object.entries(patch).filter(([, v]) => v !== undefined);
    await q(
      `update followup_enrollments set ${campos.map(([k], n) => `${k} = $${n + 3}`).join(", ")} where id = $1 and organization_id = $2`,
      [id, orgId, ...campos.map(([, v]) => v)],
    );
  },
  agoraNoBanco: async () => new Date((await q("select public.fn_agora() a"))[0].a).toISOString(),
};

const no = (id: string, type: string, config: unknown) => ({ id, type, label: id, position: { x: 0, y: 0 }, config });
const aresta = (source: string, target: string, condition: unknown = { type: "always" }) => ({
  id: `${source}-${target}`,
  source,
  target,
  priority: 0,
  condition,
});
const PERGUNTA = no("envia", "action", { mode: "text", body: "Posso confirmar?" });
const espera = (id: string) =>
  no(id, "match_reply", { branches: [{ id: "sim", op: "eq", label: "Sim", pattern: "sim" }], grace_timeout_ms: 7_200_000 });
const FINS = [no("fim_sim", "end", { outcome: "converted" }), no("fim_nao", "end", { outcome: "exhausted" })];
const SAIDAS = (id: string) => [aresta(id, "fim_sim", { type: "branch", branch_id: "sim" }), aresta(id, "fim_nao")];

const DIRETO = { nodes: [PERGUNTA, espera("espera"), ...FINS], edges: [aresta("envia", "espera"), ...SAIDAS("espera")] };
const COM_CONDICAO = {
  nodes: [
    PERGUNTA,
    no("cond", "condition", { combinator: "and", checks: [{ field: "steps_taken", op: "gte", value: 0 }] }),
    espera("espera"),
    ...FINS,
  ],
  edges: [
    aresta("envia", "cond"),
    aresta("cond", "espera", { type: "cond_result", value: true }),
    aresta("cond", "fim_nao", { type: "cond_result", value: false }),
    ...SAIDAS("espera"),
  ],
};
const DUAS_ESPERAS = {
  nodes: [PERGUNTA, espera("espera"), espera("outra"), ...FINS],
  edges: [
    aresta("envia", "espera"),
    aresta("espera", "outra", { type: "branch", branch_id: "sim" }),
    aresta("espera", "fim_nao"),
    ...SAIDAS("outra"),
  ],
};

/** Inscrição parada no bloco de mensagem, com o turno em andamento e a mensagem já enviada. */
async function perguntaEnviada(grafo: unknown) {
  const org = randomUUID();
  await q("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Espera','Espera')", [org]);
  const contato = (await q("insert into contacts(organization_id,display_name) values($1,'Contato') returning id", [org]))[0].id as string;
  const versao = (await q("insert into followup_flow_versions(organization_id,graph) values($1,$2) returning id", [
    org, JSON.stringify(flowGraphSchema.parse(grafo)),
  ]))[0].id;
  const ponteiro = (await q(
    "insert into followup_flow_pointers(organization_id,name,status,active_version_id,handoff_policy,trigger_config) values($1,'Fluxo','active',$2,'pause','{\"kind\":\"manual\"}') returning id",
    [org, versao],
  ))[0].id;
  const origem = await criarOrigemDeFollowup(pool, org, contato);
  const canal = (await q("select channel_session_id c from conversations where id=$1", [origem.conversation_id]))[0].c;
  const id = (await q(
    `insert into followup_enrollments(organization_id,pointer_id,version_id,contact_id,current_node_id,status,next_eval_at,steps_taken,conversation_id,service_boundary)
     values($1,$2,$3,$4,'envia','active',now()-interval '1 second',0,$5,$6::jsonb) returning id`,
    [org, ponteiro, versao, contato, origem.conversation_id, JSON.stringify(origem)],
  ))[0].id as string;

  const db = createPgAdminClient(pool);
  const jobs: FollowupJobRequest[] = [];
  const tique = async () => {
    await q("update followup_enrollments set next_eval_at=now()-interval '1 second' where id=$1 and status='active'", [id]);
    await runFollowupTick({ db, clock: relogioAncoradoNoBanco(), enqueueJob: async (j) => void jobs.push(j) }, { limit: 5 });
  };
  await tique();
  expect(jobs).toHaveLength(1);
  const job = (await q(
    `insert into job_queue(organization_id,contact_id,kind,status,payload,locked_by,locked_at,attempts)
     values($1,$2,'followup_turn','running',$3,'w',now(),1) returning id, locked_at::text em`,
    [org, contato, JSON.stringify(jobs[0]!.payload)],
  ))[0];
  const mensagem = async (direction: string, body: string, em: Date, mid = randomUUID()) => {
    await q(
      `insert into messages(id,organization_id,contact_id,conversation_id,channel_session_id,direction,type,body,status,external_id,sent_at)
       values($1,$2,$3,$4,$5,$6,'text',$7,$8,$9,$10)`,
      [mid, org, contato, origem.conversation_id, canal, direction, body, direction === "inbound" ? "received" : "sent", randomUUID(), em.toISOString()],
    );
    return mid;
  };
  await dormir(20);
  const enviada = await agora();
  const mid = await mensagem("outbound", "Posso confirmar?", enviada);
  await q("insert into send_ledger(id,organization_id,contact_id,job_id,seq,body_hash,status,crm_message_id) values($1,$2,$3,$4,1,'h','accepted',$1)", [
    mid, org, contato, job.id,
  ]);
  await dormir(20);

  const responder = async (texto: string, em: Date) => {
    await mensagem("inbound", texto, em);
    const evento = {
      id: randomUUID(), organization_id: org, event_type: "message.received", entity_kind: "message", entity_id: null,
      payload: { contact_id: contato, sent_at: em.toISOString() }, metadata: {}, consumed_by: [], attempts: 0, created_at: em.toISOString(),
    } as EventRow;
    return applyReactivityEvent(reatividade, () => new Date(), evento);
  };
  const terminarTurno = () =>
    completeTurnForEnrollment(db, org, id, "envia", { kind: "sent" }, relogioAncoradoNoBanco(), job.id, {
      worker_id: "w",
      acquired_at: job.em,
    });
  const linha = async () => (await q("select status,outcome,current_node_id from followup_enrollments where id=$1", [id]))[0];
  /** Os tiques do cron sem adiantar o prazo: só anda o que está vencido. */
  const cron = async () => {
    for (let i = 0; i < 6; i++) {
      await runFollowupTick({ db, clock: relogioAncoradoNoBanco(), enqueueJob: async (j) => void jobs.push(j) }, { limit: 5 });
    }
  };
  return { enviada, responder, terminarTurno, linha, cron };
}

describe.each([
  ["mensagem → espera", DIRETO],
  ["mensagem → condição → espera", COM_CONDICAO],
])("%s", (_nome, grafo) => {
  it("a resposta entre o envio e o fim do turno é a resposta desta pergunta", async () => {
    const c = await perguntaEnviada(grafo);
    await c.responder("sim", await agora());
    await dormir(20);
    await c.terminarTurno();
    await c.cron();
    expect(await c.linha()).toMatchObject({ status: "completed", outcome: "converted" });
  });

  it("a resposta escrita no intervalo e recebida só depois de a espera estacionar acorda a espera", async () => {
    const c = await perguntaEnviada(grafo);
    const escritaEm = await agora();
    await dormir(20);
    await c.terminarTurno();
    await c.cron();
    expect(await c.linha()).toMatchObject({ status: "waiting_reply", current_node_id: "espera" });

    expect(await c.responder("sim", escritaEm)).toEqual({ matched: true, reacted: 1 });
    await c.cron();
    expect(await c.linha()).toMatchObject({ status: "completed", outcome: "converted" });
  });

  it("controle: mensagem anterior ao envio não responde a pergunta", async () => {
    const c = await perguntaEnviada(grafo);
    await c.responder("sim", new Date(c.enviada.getTime() - 30_000));
    await c.terminarTurno();
    await c.cron();
    expect(await c.linha()).toMatchObject({ status: "waiting_reply", current_node_id: "espera" });
    expect(await c.responder("sim", new Date(c.enviada.getTime() - 20_000))).toEqual({ matched: true, reacted: 0 });
  });
});

it("a mesma resposta não vale para duas esperas seguidas", async () => {
  const c = await perguntaEnviada(DUAS_ESPERAS);
  await c.responder("sim", await agora());
  await dormir(20);
  await c.terminarTurno();
  await c.cron();
  expect(await c.linha()).toMatchObject({ status: "waiting_reply", current_node_id: "outra" });
});
