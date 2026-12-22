import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import pg from "pg";

import type * as FollowupTurn from "@/lib/agent-engine/agent/followup-turn";
import type * as Scheduler from "@/lib/agent-engine/cron/scheduler";
import type * as Providers from "@/lib/agent-engine/edge/llm/providers";
import type * as ObsLogger from "@/lib/agent-engine/obs/logger";
import type * as Queue from "@/lib/agent-engine/queue/queue";
import type * as FronteiraServer from "@/lib/atendimento/fronteira-server";
import type * as Dispor from "@/workers/agent-worker/dispor-job-apos-falha";

import { pgComoSupabase } from "../pg-como-supabase";

/**
 * RETOMADA APROVADA: ou a mensagem chega ao cliente, ou quem aprovou fica sabendo.
 *
 * A rota agendava o `followup_turn` sem fronteira de atendimento e com
 * `promise: null`, que o turno recusava: 342 aprovações de uma empresa morreram
 * caladas. Aqui o caminho roda INTEIRO contra Postgres real: a rota, o disparo
 * do cron, a trava do worker (`withServiceJob`), o turno e a disposição da
 * falha. Dublado só o que é de fora: sessão, transporte do PostgREST, modelo e
 * canal.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}
const URL_DO_BANCO = `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`;
process.env.SUPABASE_DB_URL = URL_DO_BANCO;
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://placeholder.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "placeholder-anon";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "placeholder-service";

const ORG = "1310aaaa-0000-4000-8000-000000000001";
const OUTRA_ORG = "1310bbbb-0000-4000-8000-000000000001";
const USUARIO = "1310aaaa-0000-4000-8000-000000000002";
const CANAL = "1310aaaa-0000-4000-8000-000000000003";
const FUNIL = "1310aaaa-0000-4000-8000-000000000004";
const ETAPA = "1310aaaa-0000-4000-8000-000000000005";
const AGENTE = "1310aaaa-0000-4000-8000-000000000006";
const VERSAO = "1310aaaa-0000-4000-8000-000000000007";

const pool = new pg.Pool({ connectionString: URL_DO_BANCO, max: 4 });

const mocks = vi.hoisted(() => ({ banco: null as unknown, audit: vi.fn(async (_: unknown) => undefined) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: "1310aaaa-0000-4000-8000-000000000002", idioma: "pt-BR" },
    org: { orgId: "1310aaaa-0000-4000-8000-000000000001", role: "agent" },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => mocks.banco }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.banco }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));

let m: {
  POST: (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
  followup: typeof FollowupTurn;
  scheduler: typeof Scheduler;
  queue: typeof Queue;
  fronteira: typeof FronteiraServer;
  dispor: typeof Dispor;
  providers: typeof Providers;
  logger: typeof ObsLogger;
};
let enviados: string[] = [];

interface Caso {
  contato: string;
  conversa: string | null;
  negocio: string;
  proposta: string;
}

async function novoCaso(o: { conversa?: boolean; grupo?: boolean } = {}): Promise<Caso> {
  const contato = crypto.randomUUID();
  const negocio = crypto.randomUUID();
  const proposta = crypto.randomUUID();
  const conversa = o.conversa === false ? null : crypto.randomUUID();
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number, kind) values ($1,$2,'Cliente',$3,$4)`,
    [
      contato,
      ORG,
      o.grupo ? null : `+5511${String(Math.floor(Math.random() * 1e9)).padStart(9, "9")}`,
      o.grupo ? "whatsapp_group" : "person",
    ],
  );
  if (conversa)
    await pool.query(
      `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group, last_message_at, last_inbound_at)
       values ($1,$2,$3,$4,'open',$5, now() - interval '3 days', now() - interval '3 days')`,
      [conversa, ORG, contato, CANAL, o.grupo === true],
    );
  await pool.query(
    `insert into crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, status)
     values ($1,$2,$3,$4,$5,'Negócio','open')`,
    [negocio, ORG, FUNIL, ETAPA, contato],
  );
  await pool.query(
    `insert into crm_lead_reactivations (id, lead_id, organization_id, expires_at) values ($1,$2,$3, now() + interval '2 days')`,
    [proposta, negocio, ORG],
  );
  return { contato, conversa, negocio, proposta };
}

async function decidir(c: Caso, decision: "accept" | "dismiss" = "accept") {
  const res = await m.POST(
    new NextRequest("http://local/x", {
      method: "POST",
      body: JSON.stringify({ decision, proposal_id: c.proposta }),
    }),
    { params: Promise.resolve({ id: c.negocio }) },
  );
  const corpo = (await res.json()) as { data?: Record<string, unknown> };
  expect(res.status, JSON.stringify(corpo)).toBe(200);
  return corpo.data!;
}

const crons = async (contato: string) =>
  (await pool.query<{ payload: Record<string, unknown> }>(`select payload from cron_jobs where contact_id = $1`, [contato])).rows;
const avisos = async (contato: string) =>
  (
    await pool.query<{ title: string; ref_kind: string; ref_id: string }>(
      `select title, ref_kind, ref_id::text from agent_inbox_items where organization_id = $1 and contact_id = $2`,
      [ORG, contato],
    )
  ).rows;

/** O ciclo do worker: claim, trava, turno e, no erro, a disposição real. */
async function rodarFila(contato: string): Promise<string> {
  const [job] = await m.queue.claimJobs(pool, { workerId: "retomada", maxConcurrency: 1 });
  expect(job?.contact_id).toBe(contato);
  let mandou = false;
  const uso = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  const log = m.logger.createLogger();
  const handler = m.followup.createFollowupTurnHandler({
    crmCfg: { supabase: {} as never },
    llmCfg: { openrouterApiKey: "fake" },
    knobs: {
      historyLimit: 10,
      maxContextTokens: 1000,
      notesIndexMaxTokens: 500,
      maxSteps: 12,
      queuedRetryDelayMs: 1000,
      breaker: {
        exactFailureWarn: 2,
        exactFailureBlock: 5,
        sameToolFailureWarn: 3,
        sameToolFailureHalt: 8,
        noProgressWarn: 3,
        noProgressBlock: 5,
      },
    },
    log,
    registry: m.providers.createFakeRegistry((async () => {
      if (!mandou) {
        mandou = true;
        return {
          content: [
            { type: "tool-call", toolCallId: "c1", toolName: "send_message", input: JSON.stringify({ body: "Oi! Ainda posso ajudar?" }) },
          ],
          finishReason: { unified: "tool-calls", raw: undefined },
          usage: uso,
          warnings: [],
        };
      }
      return {
        content: [
          { type: "text", text: JSON.stringify({ commitments: [], objections: [], next_action: null, rolling_summary: "x" }) },
        ],
        finishReason: { unified: "stop", raw: undefined },
        usage: uso,
        warnings: [],
      };
    }) as never),
    channel: () => ({
      channel: "captura",
      send: async (i: { body: string }) => {
        enviados.push(i.body);
        // O adaptador real grava o recibo: é por ele que se sabe que saiu.
        await pool.query(
          `insert into send_ledger (organization_id, contact_id, job_id, seq, body_hash, status) values ($1,$2,$3,1,'h','accepted')
           on conflict (job_id, seq) do nothing`,
          [ORG, contato, job!.id],
        );
        return { kind: "sent" as const, idempotencyKey: crypto.randomUUID(), messageId: crypto.randomUUID() };
      },
      sessionHealth: async () => ({ healthy: true, status: "WORKING" }),
      capabilities: () => ({ freeform: true, media: true, audio: true }),
      costPerMessage: () => ({ currency: "BRL", cents: 0 }),
    }),
    clock: () => new Date("2026-09-04T17:30:00Z"),
    sleep: async () => {},
  } as never);
  try {
    await m.fronteira.withServiceJob(pool, job!, () => handler(job!, pool, { workerId: "retomada" }));
    await m.queue.completeJob(pool, job!.id, "retomada");
  } catch (err) {
    const stale = (err as Error).message === "service_boundary_stale";
    if (!stale) throw err;
    await m.dispor.disporJobAposFalha(pool, job!, "retomada", err, true, log);
  }
  return job!.id;
}

const disparar = () =>
  m.scheduler.tickCron(
    pool,
    { batchSize: 10, staggerWindowMs: 0, retryBaseMs: 1000, now: () => Date.now() + 1000 },
    m.logger.createLogger(),
  );
const statusDo = async (job: string) =>
  (await pool.query<{ status: string }>(`select status from job_queue where id = $1`, [job])).rows[0]!.status;

beforeAll(async () => {
  mocks.banco = pgComoSupabase(pool);
  m = {
    POST: (await import("@/app/api/v1/leads/[id]/reactivation/route")).POST,
    followup: await import("@/lib/agent-engine/agent/followup-turn"),
    scheduler: await import("@/lib/agent-engine/cron/scheduler"),
    queue: await import("@/lib/agent-engine/queue/queue"),
    fronteira: await import("@/lib/atendimento/fronteira-server"),
    dispor: await import("@/workers/agent-worker/dispor-job-apos-falha"),
    providers: await import("@/lib/agent-engine/edge/llm/providers"),
    logger: await import("@/lib/agent-engine/obs/logger"),
  };
  await pool.query("delete from platform_config where chave = 'MODELOS_DA_INSTALACAO'");
  await pool.query("insert into platform_config(chave, valor, eh_segredo) values('MODELOS_DA_INSTALACAO', '*', false)");
  await pool.query(`insert into auth.users (id, email) values ($1,'retomada@teste.local') on conflict do nothing`, [USUARIO]);
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values
       ($1,'retomada-a','Retomada A','Retomada A'), ($2,'retomada-b','Retomada B','Retomada B') on conflict do nothing`,
    [ORG, OUTRA_ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'retomada-canal','WORKING','\\x00'::bytea) on conflict do nothing`,
    [CANAL, ORG],
  );
  await pool.query(`insert into crm_pipelines (id, organization_id, name, slug) values ($1,$2,'Funil','funil-1310') on conflict do nothing`, [FUNIL, ORG]);
  await pool.query(
    `insert into crm_stages (id, organization_id, pipeline_id, name, slug, position) values ($1,$2,$3,'Etapa','etapa-1310',1000) on conflict do nothing`,
    [ETAPA, ORG, FUNIL],
  );
  await pool.query(
    `with v as (insert into playbook_versions (organization_id, layer, content)
       select null, 'platform', E'## Identidade\\nAssistente de teste.'
       where not exists (select 1 from playbook_pointers where organization_id is null and layer = 'platform') returning id)
     insert into playbook_pointers (organization_id, layer, version_id) select null, 'platform', id from v`,
  );
  await pool.query(
    `insert into ai_agents (id, organization_id, name, system_prompt, kind) values ($1,$2,'Vendedor','você é um vendedor','mcp_agent') on conflict do nothing`,
    [AGENTE, ORG],
  );
  await pool.query(
    `insert into ai_agent_versions (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status, published_at)
     values ($1,$2,$3,1,'você é um vendedor','anthropic','claude-teste',$4,'published',now()) on conflict do nothing`,
    [VERSAO, ORG, AGENTE, CANAL],
  );
});

afterAll(async () => {
  await pool.query("delete from platform_config where chave = 'MODELOS_DA_INSTALACAO'");
  await pool.end();
});

beforeEach(async () => {
  enviados = [];
  mocks.audit.mockClear();
  await pool.query(`update job_queue set status = 'done' where status in ('pending','running')`);
  await pool.query(`update cron_jobs set enabled = false`);
  await pool.query(`update ai_agents set published_version_id = $1, paused_at = null, operation_mode = 'automatic' where id = $2`, [VERSAO, AGENTE]);
});

describe("a retomada aprovada sai, com a fronteira do atendimento capturada na aprovação", () => {
  it("rota, cron, trava e turno: a mensagem chega e ninguém recebe aviso", async () => {
    const c = await novoCaso();
    const r = await decidir(c);
    expect(r.envio_agendado).toBe(true);

    const [cron] = await crons(c.contato);
    expect(cron!.payload).toMatchObject({
      source: "reactivation",
      proposal_id: c.proposta,
      service_boundary: { organization_id: ORG, contact_id: c.contato, conversation_id: c.conversa },
    });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "followup.scheduled", organizationId: ORG, actorUserId: USUARIO }),
    );

    expect((await disparar()).fired).toBe(1);
    const job = await rodarFila(c.contato);
    expect(enviados).toHaveLength(1);
    expect(await statusDo(job)).toBe("done");
    expect(await avisos(c.contato)).toEqual([]);
    expect(r).toMatchObject({ motivo: null, conversation_id: c.conversa });
  });

  it("atendimento encerrado com dono antigo: reabre, solta o dono e a mensagem sai", async () => {
    const c = await novoCaso();
    await pool.query(
      `update conversations set status = 'closed', assignee_kind = 'user', assigned_to_user_id = $2 where id = $1`,
      [c.conversa, USUARIO],
    );
    expect(await decidir(c)).toMatchObject({ envio_agendado: true, conversation_id: c.conversa });
    await disparar();
    await rodarFila(c.contato);
    expect(enviados).toHaveLength(1);
  });

  it("a recusa não agenda nem escreve nada na tela", async () => {
    const c = await novoCaso();
    expect(await decidir(c, "dismiss")).toMatchObject({ status: "dismissed", envio_agendado: false, mensagem: null });
    expect(await crons(c.contato)).toEqual([]);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "lead.reactivation_dismissed", organizationId: ORG, resourceId: c.negocio }),
    );
  });
});

describe("o que não vai sair é dito na hora, e nada é agendado", () => {
  const casos: Array<[string, string, (c: Caso) => Promise<unknown>]> = [
    ["nenhum agente publicado", "sem_agente", () => pool.query(`update ai_agents set published_version_id = null where id = $1`, [AGENTE])],
    ["agente pausado", "agente_pausado", () => pool.query(`update ai_agents set paused_at = now() where id = $1`, [AGENTE])],
    [
      "conversa com uma pessoa",
      "conversa_com_a_equipe",
      (c) =>
        pool.query(`update conversations set assignee_kind = 'user', assigned_to_user_id = $2 where id = $1`, [c.conversa, USUARIO]),
    ],
    ["contato bloqueado", "contato_bloqueado", (c) => pool.query(`update contacts set is_blocked = true where id = $1`, [c.contato])],
    ["contato anonimizado", "contato_anonimizado", (c) => pool.query(`update contacts set is_anonymized = true, anonymized_at = now() where id = $1`, [c.contato])],
    ["só atendimento humano", "conversa_com_a_equipe", (c) => pool.query(`update contacts set force_human = true where id = $1`, [c.contato])],
    [
      "retorno já agendado",
      "retorno_ja_agendado",
      (c) =>
        pool.query(
          `insert into cron_jobs (organization_id, contact_id, kind, job_kind, payload, next_run_at) values ($1,$2,'at','followup_turn','{}', now() + interval '1 day')`,
          [ORG, c.contato],
        ),
    ],
  ];
  it.each(casos)("%s", async (_nome, motivo, preparar) => {
    const c = await novoCaso();
    await preparar(c);
    const antes = (await crons(c.contato)).length;
    const r = await decidir(c);
    expect(r).toMatchObject({ status: "accepted", envio_agendado: false, motivo });
    expect(r.mensagem).toMatch(/^Aprovada/);
    expect(r.conversation_id).toBe(motivo === "contato_anonimizado" ? null : c.conversa);
    expect(await crons(c.contato)).toHaveLength(antes);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "lead.reactivation_accepted",
        metadata: expect.objectContaining({ envio_agendado: false, motivo }),
      }),
    );
  });

  it("sem conversa: não cria uma para poder agendar", async () => {
    const c = await novoCaso({ conversa: false });
    expect(await decidir(c)).toMatchObject({ envio_agendado: false, motivo: "sem_conversa", conversation_id: null });
    const { rows } = await pool.query(`select 1 from conversations where contact_id = $1`, [c.contato]);
    expect(rows).toEqual([]);
  });

  it("grupo", async () => {
    const c = await novoCaso({ grupo: true });
    expect(await decidir(c)).toMatchObject({ envio_agendado: false, motivo: "grupo", conversation_id: c.conversa });
  });

  it("agente assistido: agenda, e a tela diz que é uma sugestão a revisar", async () => {
    await pool.query(`update ai_agents set operation_mode = 'assisted' where id = $1`, [AGENTE]);
    const c = await novoCaso();
    const r = await decidir(c);
    expect(r.envio_agendado).toBe(true);
    expect(r.mensagem).toContain("sugestão de mensagem");
  });

  it("o contato de outra empresa não é lido", async () => {
    const c = await novoCaso();
    const { verificarEnvioDaRetomada } = await import("@/lib/leads/envio-da-retomada");
    expect(
      await verificarEnvioDaRetomada(
        { pool, llmCfg: {} as never, log: m.logger.createLogger() },
        { organizationId: OUTRA_ORG, contactId: c.contato },
      ),
    ).toEqual({ envia: false, motivo: "sem_contato", conversationId: null });
  });
});

describe("a falha depois da aprovação aparece na Central", () => {
  it("uma pessoa assume entre a aprovação e o turno: nada sai, e a Central avisa uma vez", async () => {
    const c = await novoCaso();
    await decidir(c);
    await disparar();
    await pool.query(`update conversations set assignee_kind = 'user', assigned_to_user_id = $2 where id = $1`, [c.conversa, USUARIO]);
    await rodarFila(c.contato);
    expect(enviados).toEqual([]);
    expect(await avisos(c.contato)).toEqual([
      { title: "A retomada aprovada não foi enviada", ref_kind: "conversation", ref_id: c.conversa },
    ]);
  });

  it("trabalho antigo, sem fronteira: a trava continua recusando, e ele não é reaberto", async () => {
    const c = await novoCaso();
    await pool.query(
      `insert into cron_jobs (organization_id, contact_id, kind, job_kind, payload, next_run_at)
       values ($1,$2,'at','followup_turn',$3, now() - interval '1 minute')`,
      [ORG, c.contato, { reason: "Retomada de contato autorizada por um humano", promise: null, promised_at: null, source: "reactivation", proposal_id: c.proposta }],
    );
    await disparar();
    const job = await rodarFila(c.contato);
    expect(enviados).toEqual([]);
    expect(await statusDo(job)).toBe("failed");
    expect(await avisos(c.contato)).toHaveLength(1);

    // Nada recria o trabalho recusado: nem o disparo seguinte, nem uma aprovação nova de outro cliente.
    await disparar();
    await decidir(await novoCaso());
    expect(await statusDo(job)).toBe("failed");
    const { rows } = await pool.query(`select id from job_queue where contact_id = $1`, [c.contato]);
    expect(rows).toHaveLength(1);
  });
});
