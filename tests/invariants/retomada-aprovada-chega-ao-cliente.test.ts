import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import pg from "pg";

import type * as RotaDeRespostas from "@/app/api/v1/ai/replies/[id]/route";
import type * as ApprovedReply from "@/lib/agent-engine/agent/approved-reply";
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
process.env.OPENROUTER_API_KEY = "fake";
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
/** Global da instalação: volta ao que era no fim do arquivo. */
let modoDeCobranca = "desligado";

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

/** A recusa com erro: o status e o texto que a tela mostra. */
async function decidirComErro(c: Caso) {
  const res = await m.POST(
    new NextRequest("http://local/x", {
      method: "POST",
      body: JSON.stringify({ decision: "accept", proposal_id: c.proposta }),
    }),
    { params: Promise.resolve({ id: c.negocio }) },
  );
  return { status: res.status, corpo: JSON.stringify(await res.json()) };
}

async function outroNegocio(c: Caso): Promise<Caso> {
  const negocio = crypto.randomUUID();
  const proposta = crypto.randomUUID();
  await pool.query(
    `insert into crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, status)
     values ($1,$2,$3,$4,$5,'Outro negócio','open')`,
    [negocio, ORG, FUNIL, ETAPA, c.contato],
  );
  await pool.query(
    `insert into crm_lead_reactivations (id, lead_id, organization_id, expires_at) values ($1,$2,$3, now() + interval '2 days')`,
    [proposta, negocio, ORG],
  );
  return { ...c, negocio, proposta };
}

const conversa = async (c: Caso) =>
  (
    await pool.query<{
      status: string;
      assigned_to_user_id: string | null;
      active_ai_agent_id: string | null;
      last_handoff_at: Date | null;
    }>(`select status, assigned_to_user_id, active_ai_agent_id, last_handoff_at from conversations where id = $1`, [c.conversa])
  ).rows[0]!;
const statusDaProposta = async (c: Caso) =>
  (await pool.query<{ status: string }>(`select status from crm_lead_reactivations where id = $1`, [c.proposta])).rows[0]!.status;

/** O teto de gasto da empresa, atingido. */
async function estourarTeto() {
  await pool.query(
    `insert into ai_budgets (organization_id, monthly_limit_cents, enforcement_mode, enforcement_effective_at)
     values ($1, 100, 'bloquear', now() - interval '1 day')
     on conflict (organization_id) do update set monthly_limit_cents = 100, enforcement_mode = 'bloquear',
       enforcement_effective_at = now() - interval '1 day'`,
    [ORG],
  );
  await pool.query(`insert into llm_calls (organization_id, purpose, provider, model, cost_cents) values ($1,'agent_turn','openrouter','x',500)`, [ORG]);
  await pool.query(
    `insert into agent_inbox_items (organization_id, kind, severity, title, body) values ($1,'budget_warning','warn','aviso','aviso')
     on conflict do nothing`,
    [ORG],
  );
}
async function soltarTeto() {
  await pool.query(`update ai_budgets set enforcement_mode = 'off' where organization_id = $1`, [ORG]);
  await pool.query(`delete from llm_calls where organization_id = $1 and cost_cents = 500`, [ORG]);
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

const NAO_ENVIADA = {
  type: "reactivation_not_sent",
  actor_kind: "system",
  reason: "Retomada não enviada: o negócio fechou ou mudou de contato.",
};
const naoEnviadas = async (c: Caso) =>
  (
    await pool.query(
      `select type, actor_kind, reason from crm_lead_activities where organization_id = $1 and lead_id = $2 and type = 'reactivation_not_sent'`,
      [ORG, c.negocio],
    )
  ).rows;

/** O ciclo do worker: claim, trava, turno e, no erro, a disposição real. */
async function rodarFila(
  contato: string,
  /** `enquantoEscreve`: o que muda no CRM com o modelo já trabalhando. `canalReal`: a borda de envio de verdade. */
  o: {
    enquantoEscreve?: () => Promise<unknown>;
    canalReal?: boolean;
    /** O que o modelo manda em cada passo, e o que muda antes dele. Sem isto, uma mensagem só. */
    passos?: Array<{ antes?: (job: string) => Promise<unknown>; textos: string[] }>;
    /** O turno termina em erro transitório: a fila tentaria de novo. */
    podeFalhar?: boolean;
  } = {},
): Promise<string> {
  const [job] = await m.queue.claimJobs(pool, { workerId: "retomada", maxConcurrency: 1 });
  expect(job?.contact_id).toBe(contato);
  let passo = 0;
  // Um texto por cliente: o antibanimento veta o terceiro idêntico no mesmo número.
  const texto = `Oi! Ainda posso ajudar com o pedido ${contato.slice(0, 8)}?`;
  const uso = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  const log = m.logger.createLogger();
  const handler = m.followup.createFollowupTurnHandler({
    crmCfg: { supabase: (o.canalReal ? mocks.banco : {}) as never },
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
      const atual = (o.passos ?? [{ antes: o.enquantoEscreve, textos: [texto] }])[passo++];
      if (atual) {
        await atual.antes?.(job!.id);
        return {
          content: atual.textos.map((body, i) => ({
            type: "tool-call",
            toolCallId: `c${passo}-${i}`,
            toolName: "send_message",
            input: JSON.stringify({ body }),
          })),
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
    ...(o.canalReal ? {} : { channel: () => ({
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
    }) }),
    clock: () => new Date("2026-09-04T17:30:00Z"),
    sleep: async () => {},
  } as never);
  try {
    await m.fronteira.withServiceJob(pool, job!, () => handler(job!, pool, { workerId: "retomada" }));
    await m.queue.completeJob(pool, job!.id, "retomada");
  } catch (err) {
    // A régua de `terminal` do worker: fronteira velha ou veto permanente.
    const terminal = (err as Error).message === "service_boundary_stale" || (err as { terminal?: unknown }).terminal === true;
    if (!terminal && o.podeFalhar) return job!.id;
    if (!terminal) throw err;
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
const recibos = async (job: string) =>
  (await pool.query(`select 1 from send_ledger where organization_id = $1 and job_id = $2`, [ORG, job])).rows.length;
const statusDo = async (job: string) =>
  (await pool.query<{ status: string }>(`select status from job_queue where id = $1`, [job])).rows[0]!.status;

beforeAll(async () => {
  mocks.banco = pgComoSupabase(pool);
  const { rows: cobranca } = await pool.query<{ modo: string }>(`select modo from billing_settings where id = 1`);
  modoDeCobranca = cobranca[0]?.modo ?? modoDeCobranca;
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
    `insert into user_organizations (organization_id, user_id, role) values ($1,$2,'agent') on conflict do nothing`,
    [ORG, USUARIO],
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
  await pool.query(`update billing_settings set modo = $1 where id = 1`, [modoDeCobranca]);
  await pool.end();
});

beforeEach(async () => {
  enviados = [];
  mocks.audit.mockClear();
  await pool.query(`update job_queue set status = 'done' where status in ('pending','running')`);
  await pool.query(`update cron_jobs set enabled = false`);
  await pool.query(`update channel_sessions set metadata = '{}', phone_number = null where id = $1`, [CANAL]);
  await pool.query(`update billing_settings set modo = 'desligado' where id = 1`);
  await soltarTeto();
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

  it("atendimento encerrado sem dono, com distribuição automática ligada: reabre para a IA e ninguém é sorteado", async () => {
    const c = await novoCaso();
    const controle = await novoCaso();
    await pool.query(
      `insert into channel_routing_policies (organization_id, channel_session_id, distribution_mode, default_assignee_user_id)
       values ($1,$2,'round_robin',$3)`,
      [ORG, CANAL, USUARIO],
    );
    await pool.query(
      `insert into attendant_availability (organization_id, user_id, is_available, capacity, schedule)
       values ($1,$2,true,50,'{}')
       on conflict (organization_id, user_id) do update set is_available = true, capacity = 50, schedule = '{}'`,
      [ORG, USUARIO],
    );
    try {
      await pool.query(`update conversations set active_ai_agent_id = $2 where id = $1`, [c.conversa, AGENTE]);
      await pool.query(`update conversations set status = 'closed' where id = any($1)`, [[c.conversa, controle.conversa]]);
      await pool.query(`update event_log set status = 'done' where event_type = 'conversation.routing_requested'`);
      expect(await decidir(c)).toMatchObject({ envio_agendado: true, conversation_id: c.conversa });
      // O controle reabre pelo caminho comum: prova que a distribuição está mesmo ligada.
      await pool.query(`select public.fn_service_status($1,$2,'open')`, [ORG, controle.conversa]);
      const { runRoutingWorker } = await import("@/lib/routing/worker");
      const resumo = await runRoutingWorker({ now: new Date(Date.now() + 1000) });
      expect(resumo.errors).toEqual([]);
      expect((await conversa(controle)).assigned_to_user_id, JSON.stringify(resumo)).toBe(USUARIO);
      expect(await conversa(c)).toMatchObject({ status: "ai_handling", assigned_to_user_id: null, active_ai_agent_id: AGENTE });
      await disparar();
      await rodarFila(c.contato);
      expect(enviados).toHaveLength(1);
      // Nem depois do turno: nenhum pedido ficou para a próxima rodada.
      const pedidos = await pool.query(
        `select 1 from event_log where entity_id = $1 and event_type = 'conversation.routing_requested' and status in ('pending','processing')`,
        [c.conversa],
      );
      expect(pedidos.rows).toEqual([]);
      await runRoutingWorker({ now: new Date(Date.now() + 2000) });
      expect((await conversa(c)).assigned_to_user_id).toBeNull();
    } finally {
      await pool.query(`delete from channel_routing_policies where organization_id = $1`, [ORG]);
    }
  });

  it("dois negócios do mesmo contato: uma mensagem só, em sequência ou ao mesmo tempo", async () => {
    const c = await novoCaso();
    const outro = await outroNegocio(c);
    expect((await decidir(c)).envio_agendado).toBe(true);
    // Com o cron já disparado, quem segura é o job que ainda está na fila.
    await disparar();
    expect(await decidir(outro)).toMatchObject({ envio_agendado: false, motivo: "retorno_ja_agendado" });
    expect(await crons(c.contato)).toHaveLength(1);
    await rodarFila(c.contato);
    expect(enviados).toHaveLength(1);

    const d = await novoCaso();
    const juntos = await Promise.all([d, await outroNegocio(d), await outroNegocio(d)].map((x) => decidir(x)));
    expect(juntos.filter((r) => r.envio_agendado)).toHaveLength(1);
    expect(await crons(d.contato)).toHaveLength(1);
  });

  it("saiu uma retomada há menos de 24 h: a de outro negócio do mesmo contato espera", async () => {
    const c = await novoCaso();
    const outro = await outroNegocio(c);
    await decidir(c);
    await disparar();
    const job = await rodarFila(c.contato);
    expect(enviados).toHaveLength(1);

    const r = await decidir(outro);
    expect(r).toMatchObject({ status: "pending", envio_agendado: false, motivo: "retomada_recente" });
    expect(r.mensagem).toBe("Este contato já recebeu uma mensagem de retomada nas últimas 24 horas.");
    expect(await statusDaProposta(outro)).toBe("pending");
    expect(await crons(c.contato)).toHaveLength(1);

    // Passadas as 24 h, ela vai.
    await pool.query(`update send_ledger set updated_at = now() - interval '25 hours' where job_id = $1`, [job]);
    expect((await decidir(outro)).envio_agendado).toBe(true);
  });

  it.each(["queued", "requested"])("conexão caída, mensagem retida (%s): a do segundo negócio espera", async (retida) => {
    const c = await novoCaso();
    const outro = await outroNegocio(c);
    await decidir(c);
    await disparar();
    const job = await rodarFila(c.contato);
    const { rows } = await pool.query<{ id: string }>(`update send_ledger set status = $2 where job_id = $1 returning id`, [job, retida]);
    const mensagem = rows[0]!.id;
    // A mensagem nasce com o id do recibo (`internalMessageId`).
    await pool.query(
      `insert into messages (id, organization_id, conversation_id, contact_id, channel_session_id, direction, type, body, status, sent_at)
       values ($1,$2,$3,$4,$5,'outbound','text','Oi','queued', now())`,
      [mensagem, ORG, c.conversa, c.contato, CANAL],
    );
    expect(await decidir(outro)).toMatchObject({ status: "pending", envio_agendado: false, motivo: "retomada_recente" });

    // A que falhou de vez não vai mais sair: a outra pode ir.
    await pool.query(`update messages set status = 'failed' where id = $1`, [mensagem]);
    expect((await decidir(outro)).envio_agendado).toBe(true);
  });

  it("recibo aberto que nunca virou mensagem não conta nas 24 h", async () => {
    const c = await novoCaso();
    const outro = await outroNegocio(c);
    await decidir(c);
    await disparar();
    const job = await rodarFila(c.contato);
    await pool.query(`update send_ledger set status = 'requested' where job_id = $1`, [job]);
    expect((await decidir(outro)).envio_agendado).toBe(true);
  });

  it("a retomada que falhou não impede a próxima", async () => {
    const c = await novoCaso();
    const outro = await outroNegocio(c);
    await decidir(c);
    await disparar();
    const job = await rodarFila(c.contato);
    await pool.query(`update send_ledger set status = 'failed' where job_id = $1`, [job]);
    expect((await decidir(outro)).envio_agendado).toBe(true);
  });

  /** A pessoa aprova a sugestão pendente da conversa, como a tela faz. Devolve o job do envio. */
  async function aprovarSugestao(c: Caso): Promise<string> {
    const { rows } = await pool.query<{ id: string; revision: string; edited_body: string }>(
      `select id, revision::text, edited_body from ai_reply_drafts
        where organization_id = $1 and conversation_id = $2 and status = 'pending'`,
      [ORG, c.conversa],
    );
    expect(rows).toHaveLength(1);
    const tx = await pool.connect();
    try {
      await tx.query("begin");
      await tx.query("set local role authenticated");
      await tx.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: USUARIO, role: "authenticated", aal: "aal1" }),
      ]);
      const aprovada = await tx.query<{ job: string }>("select fn_reply_action($1,$2,$3,'approve',$4,null) as job", [
        ORG,
        rows[0]!.id,
        rows[0]!.revision,
        rows[0]!.edited_body,
      ]);
      await tx.query("commit");
      return aprovada.rows[0]!.job;
    } finally {
      tx.release();
    }
  }
  /** O desfecho do envio aprovado: o recibo aceito e o trabalho concluído. */
  async function sugestaoSaiu(c: Caso, job: string) {
    await pool.query(
      `insert into send_ledger (organization_id, contact_id, job_id, seq, body_hash, status) values ($1,$2,$3,1,'h','accepted')`,
      [ORG, c.contato, job],
    );
    await pool.query(`update job_queue set status = 'done' where id = $1`, [job]);
  }

  it("agente assistido: a sugestão aprovada conta nas 24 h como o envio automático", async () => {
    await pool.query(`update ai_agents set operation_mode = 'assisted' where id = $1`, [AGENTE]);
    const c = await novoCaso();
    const outro = await outroNegocio(c);
    await decidir(c);
    await disparar();
    await rodarFila(c.contato);
    expect(enviados).toEqual([]);

    const job = await aprovarSugestao(c);
    // Aprovada e ainda na fila: vale como a retomada automática que ainda não saiu.
    expect(await decidir(outro)).toMatchObject({ status: "pending", envio_agendado: false, motivo: "retorno_ja_agendado" });
    await sugestaoSaiu(c, job);
    expect(await decidir(outro)).toMatchObject({ status: "pending", envio_agendado: false, motivo: "retomada_recente" });

    await pool.query(`update send_ledger set updated_at = now() - interval '25 hours' where job_id = $1`, [job]);
    expect((await decidir(outro)).envio_agendado).toBe(true);
  });

  it("agente assistido: resposta aprovada que não veio de uma retomada não conta", async () => {
    await pool.query(`update ai_agents set operation_mode = 'assisted' where id = $1`, [AGENTE]);
    const c = await novoCaso();
    await pool.query(`select fn_service_begin($1,$2)`, [ORG, c.contato]);
    const { rows } = await pool.query<{ id: string }>(`select id from fn_reply_begin($1,$2,$3,$4,$5)`, [
      ORG,
      c.conversa,
      AGENTE,
      VERSAO,
      crypto.randomUUID(),
    ]);
    await pool.query(`update ai_reply_drafts set status = 'pending', original_body = 'Oi', edited_body = 'Oi' where id = $1`, [rows[0]!.id]);
    await sugestaoSaiu(c, await aprovarSugestao(c));
    expect((await decidir(c)).envio_agendado).toBe(true);
  });

  const vinculo = async (job: string) =>
    (await pool.query<{ v: string | null }>(`select payload->>'reply_draft_id' as v from job_queue where id = $1`, [job])).rows[0]!.v;

  it("agente assistido: a retomada que encontra uma resposta comum já aprovada não a conta como sua", async () => {
    await pool.query(`update ai_agents set operation_mode = 'assisted' where id = $1`, [AGENTE]);
    const c = await novoCaso();
    const outro = await outroNegocio(c);
    await decidir(c);
    await disparar();
    const { rows } = await pool.query<{ id: string }>(`select id from fn_reply_begin($1,$2,$3,$4,$5)`, [
      ORG,
      c.conversa,
      AGENTE,
      VERSAO,
      crypto.randomUUID(),
    ]);
    await pool.query(`update ai_reply_drafts set status = 'pending', original_body = 'Oi', edited_body = 'Oi' where id = $1`, [rows[0]!.id]);
    const aprovada = await aprovarSugestao(c);
    await sugestaoSaiu(c, aprovada);

    const job = await rodarFila(c.contato);
    expect((await pool.query(`select id from ai_reply_drafts where conversation_id = $1`, [c.conversa])).rows).toEqual([{ id: rows[0]!.id }]);
    expect(await vinculo(job)).toBeNull();
    expect((await decidir(outro)).envio_agendado).toBe(true);
  });

  it("agente assistido: a nova tentativa do mesmo trabalho não perde o vínculo da sugestão já aprovada", async () => {
    await pool.query(`update ai_agents set operation_mode = 'assisted' where id = $1`, [AGENTE]);
    const c = await novoCaso();
    const outro = await outroNegocio(c);
    await decidir(c);
    await disparar();
    const job = await rodarFila(c.contato);
    const primeiro = await vinculo(job);
    expect(primeiro).not.toBeNull();
    await sugestaoSaiu(c, await aprovarSugestao(c));

    await pool.query(`update job_queue set status = 'pending', run_after = now(), attempts = 0 where id = $1`, [job]);
    expect(await rodarFila(c.contato)).toBe(job);
    expect(await vinculo(job)).toBe(primeiro);
    expect(await decidir(outro)).toMatchObject({ envio_agendado: false, motivo: "retomada_recente" });
  });

  it("o aceite só existe junto com o agendamento: interrompido no meio, a proposta segue esperando", async () => {
    const c = await novoCaso();
    // Segura o contato e para a aprovação logo antes de agendar, onde o processo poderia morrer.
    const trava = await pool.connect();
    let resposta: Promise<Record<string, unknown>>;
    try {
      await trava.query("begin");
      await trava.query("select public.fn_service_lock($1,$2)", [ORG, c.contato]);
      resposta = decidir(c);
      await vi.waitFor(
        async () => {
          const { rows } = await pool.query(
            `select 1 from pg_locks where locktype = 'advisory' and not granted
               and database = (select oid from pg_database where datname = current_database())`,
          );
          expect(rows).toHaveLength(1);
        },
        { timeout: 10_000, interval: 50 },
      );
      expect(await statusDaProposta(c)).toBe("pending");
    } finally {
      await trava.query("rollback");
      trava.release();
    }
    expect((await resposta).envio_agendado).toBe(true);
    expect(await statusDaProposta(c)).toBe("accepted");
  });

  it("a mesma proposta aprovada duas vezes ao mesmo tempo: uma aprova, a outra recebe 409", async () => {
    const c = await novoCaso();
    const respostas = await Promise.all([decidirComErro(c), decidirComErro(c)]);
    expect(respostas.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await crons(c.contato)).toHaveLength(1);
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
      "atendimento encerrado de um colega, em número fechado pela lista de teste",
      "conversa_com_a_equipe",
      async (c) => {
        await fecharNumero();
        await pool.query(
          `update conversations set status = 'closed', assignee_kind = 'user', assigned_to_user_id = $2, assigned_to_user_name = 'Rosana' where id = $1`,
          [c.conversa, USUARIO],
        );
      },
    ],
    ["fora da lista de teste", "ia_nao_atende_o_contato", fecharNumero],
    [
      "sem autorização",
      "ia_nao_atende_o_contato",
      () => pool.query(`update channel_sessions set metadata = '{"ai_gate":"allowlist"}' where id = $1`, [CANAL]),
    ],
    [
      "o cliente é um número da própria instalação",
      "ia_nao_atende_o_contato",
      (c) =>
        pool.query(
          `update channel_sessions set phone_number = (select phone_number from contacts where id = $2) where id = $1`,
          [CANAL, c.contato],
        ),
    ],
    ["teto de gasto atingido", "sem_saldo_de_ia", estourarTeto],
    [
      "carteira de tokens vazia",
      "sem_saldo_de_ia",
      async () => {
        await pool.query(`update billing_settings set modo = 'bloquear' where id = 1`);
        await pool.query(
          `insert into billing_contracts (organization_id, plan_id, status, bloqueio_a_partir_de)
           select $1, id, 'ativa', now() - interval '1 day' from billing_plans limit 1
           on conflict (organization_id) do update set bloqueio_a_partir_de = now() - interval '1 day'`,
          [ORG],
        );
        await pool.query(
          `insert into billing_plan_adjustments (organization_id, limits) values ($1, '{"tokens_ia_mes": 0}')
           on conflict (organization_id) do update set limits = '{"tokens_ia_mes": 0}'`,
          [ORG],
        );
      },
    ],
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
  /** Só a lista de teste passa, e o cliente não está nela. */
  function fecharNumero() {
    return pool.query(`update channel_sessions set metadata = '{"ai_gate":"allowlist","ai_gate_mode":"pre_go_live"}' where id = $1`, [CANAL]);
  }

  it.each(casos)("%s", async (_nome, motivo, preparar) => {
    const c = await novoCaso();
    await preparar(c);
    const antes = (await crons(c.contato)).length;
    const conversaAntes = await conversa(c);
    const r = await decidir(c);
    expect(r).toMatchObject({ status: "pending", envio_agendado: false, motivo });
    expect(r.mensagem).not.toMatch(/Aprovada/);
    // O veto não consome a proposta: continua no negócio, para aprovar de novo.
    expect(await statusDaProposta(c)).toBe("pending");
    expect(r.conversation_id).toBe(motivo === "contato_anonimizado" ? null : c.conversa);
    expect(await crons(c.contato)).toHaveLength(antes);
    expect(await conversa(c)).toEqual(conversaAntes);
    expect(mocks.audit).not.toHaveBeenCalled();
    const { rows: registros } = await pool.query(
      `select 1 from crm_lead_activities where lead_id = $1 and type = 'reactivation_accepted'`,
      [c.negocio],
    );
    expect(registros).toEqual([]);
  });

  it("veto passageiro: passou o motivo, a mesma proposta é aprovada", async () => {
    const pausado = await novoCaso();
    await pool.query(`update ai_agents set paused_at = now() where id = $1`, [AGENTE]);
    expect((await decidir(pausado)).motivo).toBe("agente_pausado");
    await pool.query(`update ai_agents set paused_at = null where id = $1`, [AGENTE]);
    expect((await decidir(pausado)).envio_agendado).toBe(true);

    const semSaldo = await novoCaso();
    await estourarTeto();
    expect((await decidir(semSaldo)).motivo).toBe("sem_saldo_de_ia");
    await soltarTeto();
    expect((await decidir(semSaldo)).envio_agendado).toBe(true);
  });

  it("diz o nome de quem atende", async () => {
    const c = await novoCaso();
    await pool.query(
      `update conversations set assignee_kind = 'user', assigned_to_user_id = $2, assigned_to_user_name = 'Rosana' where id = $1`,
      [c.conversa, USUARIO],
    );
    expect((await decidir(c)).mensagem).toContain("está com Rosana");
  });

  it("proposta vencida que o relógio ainda não encerrou: recusa com o motivo", async () => {
    const c = await novoCaso();
    await pool.query(
      `update crm_lead_reactivations set proposed_at = now() - interval '3 days', expires_at = now() - interval '1 minute' where id = $1`,
      [c.proposta],
    );
    const r = await decidirComErro(c);
    expect(r.status).toBe(409);
    expect(r.corpo).toContain("encerrada pelo prazo");
    expect(await statusDaProposta(c)).toBe("pending");
    expect(await crons(c.contato)).toEqual([]);
  });

  it.each([
    ["o agendamento falha", "cron_jobs", "insert"],
    ["o registro da decisão falha", "crm_lead_activities", "insert"],
  ])("%s: a proposta volta a esperar, e nada fica para sair", async (_nome, tabela, evento) => {
    const c = await novoCaso();
    await pool.query(`update conversations set status = 'closed' where id = $1`, [c.conversa]);
    await pool.query(
      `create or replace function public.t1310_falha() returns trigger language plpgsql as $$ begin raise exception 'falha de teste'; end $$`,
    );
    await pool.query(`create trigger t1310_falha before ${evento} on public.${tabela} for each row execute function public.t1310_falha()`);
    try {
      expect((await decidirComErro(c)).status).toBe(500);
    } finally {
      await pool.query(`drop trigger t1310_falha on public.${tabela}`);
      await pool.query(`drop function public.t1310_falha()`);
    }
    expect(await statusDaProposta(c)).toBe("pending");
    expect((await disparar()).fired).toBe(0);
    if (tabela === "cron_jobs") expect((await conversa(c)).status).toBe("closed");
    // E a pessoa consegue aprovar de novo.
    expect((await decidir(c)).envio_agendado).toBe(true);
  });

  it("sem conversa: não cria uma para poder agendar", async () => {
    const c = await novoCaso({ conversa: false });
    expect(await decidir(c)).toMatchObject({ status: "pending", envio_agendado: false, motivo: "sem_conversa", conversation_id: null });
    expect(await statusDaProposta(c)).toBe("pending");
    const { rows } = await pool.query(`select 1 from conversations where contact_id = $1`, [c.contato]);
    expect(rows).toEqual([]);
  });

  it("grupo", async () => {
    const c = await novoCaso({ grupo: true });
    expect(await decidir(c)).toMatchObject({ envio_agendado: false, motivo: "grupo", conversation_id: c.conversa });
    expect(await statusDaProposta(c)).toBe("pending");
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

  it("o contato foi anonimizado entre a aprovação e o turno: nada sai, e ninguém é chamado a escrever a ele", async () => {
    const c = await novoCaso();
    expect((await decidir(c)).envio_agendado).toBe(true);
    await disparar();
    await pool.query(`select fn_lgpd_cascade_redact_contact($1, $2, null)`, [ORG, c.contato]);
    await rodarFila(c.contato);
    expect(enviados).toEqual([]);
    expect(await avisos(c.contato)).toEqual([]);
  });

  it("o saldo acaba entre a aprovação e o turno: nada é escrito ao cliente nem passado a uma pessoa", async () => {
    const c = await novoCaso();
    expect((await decidir(c)).envio_agendado).toBe(true);
    await disparar();
    await estourarTeto();
    await rodarFila(c.contato);
    expect(enviados).toEqual([]);
    expect(await conversa(c)).toMatchObject({ assigned_to_user_id: null, last_handoff_at: null });
    expect(await avisos(c.contato)).toEqual([
      { title: "A retomada aprovada não foi enviada", ref_kind: "conversation", ref_id: c.conversa },
    ]);
  });

  it.each<[string, (c: Caso) => Promise<unknown>]>([
    ["fechou", (c) => pool.query(`update crm_leads set status = 'won', closed_at = now() where id = $1`, [c.negocio])],
    ["foi excluído", (c) => pool.query(`delete from crm_leads where id = $1`, [c.negocio])],
    [
      "mudou de contato",
      async (c) => pool.query(`update crm_leads set contact_id = $2 where id = $1`, [c.negocio, (await novoCaso()).contato]),
    ],
  ])("o negócio %s entre a aprovação e o turno: nada sai, e não é falha", async (nome, mudar) => {
    const c = await novoCaso();
    expect((await decidir(c)).envio_agendado).toBe(true);
    await mudar(c);
    await disparar();
    const job = await rodarFila(c.contato);
    expect(enviados).toEqual([]);
    expect(await statusDo(job)).toBe("done");
    expect(await avisos(c.contato)).toEqual([]);
    // O negócio conta o que houve; o excluído não tem onde.
    expect(await naoEnviadas(c)).toEqual(nome === "foi excluído" ? [] : [NAO_ENVIADA]);
  });

  it("controle: com o negócio aberto, a borda de envio real registra a mensagem", async () => {
    const c = await novoCaso();
    await decidir(c);
    await disparar();
    const job = await rodarFila(c.contato, { canalReal: true });
    expect(await recibos(job)).toBe(1);
    expect(await naoEnviadas(c)).toEqual([]);
  });

  it.each<[string, (c: Caso) => Promise<unknown>]>([
    ["é ganho", (c) => pool.query(`update crm_leads set status = 'won', closed_at = now() where id = $1`, [c.negocio])],
    ["é perdido", (c) => pool.query(`update crm_leads set status = 'lost', lost_reason = 'price', closed_at = now() where id = $1`, [c.negocio])],
    [
      "muda de contato",
      async (c) => pool.query(`update crm_leads set contact_id = $2 where id = $1`, [c.negocio, (await novoCaso()).contato]),
    ],
  ])("o negócio %s ENQUANTO a IA escreve: nada sai, e o negócio conta o motivo uma vez", async (_nome, mudar) => {
    const c = await novoCaso();
    await decidir(c);
    await disparar();
    const job = await rodarFila(c.contato, { canalReal: true, enquantoEscreve: () => mudar(c) });
    // Nem recibo: um 'requested' ainda sairia depois e contaria como retomada.
    expect(await recibos(job)).toBe(0);
    expect(await statusDo(job)).toBe("done");
    expect(await avisos(c.contato)).toEqual([]);
    expect(await naoEnviadas(c)).toEqual([NAO_ENVIADA]);
  });

  const ganhar = (c: Caso) => pool.query(`update crm_leads set status = 'won', closed_at = now() where id = $1`, [c.negocio]);
  const saidas = async (c: Caso) =>
    (await pool.query(`select 1 from messages where organization_id = $1 and conversation_id = $2 and direction = 'outbound'`, [ORG, c.conversa])).rows.length;
  const A = (c: Caso) => `Oi! O pedido ${c.contato.slice(0, 8)} ainda está de pé?`;
  const B = (c: Caso) => `Separei três horários para a visita ${c.negocio.slice(0, 8)}, qual prefere?`;

  it("duas mensagens no MESMO passo com o negócio já ganho: nenhuma sai, e o motivo entra uma vez", async () => {
    const c = await novoCaso();
    await decidir(c);
    await disparar();
    const job = await rodarFila(c.contato, { canalReal: true, passos: [{ antes: () => ganhar(c), textos: [A(c), B(c)] }] });
    expect(await saidas(c)).toBe(0);
    expect(await recibos(job)).toBe(0);
    expect(await statusDo(job)).toBe("done");
    expect(await naoEnviadas(c)).toEqual([NAO_ENVIADA]);
  });

  it("a primeira falhou sem sair e o negócio fechou: a nova tentativa do mesmo turno também não sai", async () => {
    const c = await novoCaso();
    await decidir(c);
    await disparar();
    await pool.query(
      `create or replace function public.t1310_sem_saida() returns trigger language plpgsql as $$ begin raise exception 'falha de teste'; end $$`,
    );
    await pool.query(`create trigger t1310_sem_saida before insert on public.messages for each row execute function public.t1310_sem_saida()`);
    const soltar = () => pool.query(`drop trigger if exists t1310_sem_saida on public.messages`);
    try {
      await rodarFila(c.contato, {
        canalReal: true,
        podeFalhar: true,
        passos: [
          { textos: [A(c)] },
          { antes: async () => { await soltar(); await ganhar(c); }, textos: [B(c)] },
        ],
      });
    } finally {
      await soltar();
      await pool.query(`drop function public.t1310_sem_saida()`);
    }
    expect(await saidas(c)).toBe(0);
    expect(await naoEnviadas(c)).toEqual([NAO_ENVIADA]);
  });

  it("controle: a conversa já começou e o negócio fecha no meio: a segunda mensagem não é cortada", async () => {
    const c = await novoCaso();
    await decidir(c);
    await disparar();
    await rodarFila(c.contato, {
      canalReal: true,
      podeFalhar: true,
      passos: [
        { textos: [A(c)] },
        {
          antes: async () => {
            // Aqui não há WAHA, e a primeira fica retida: sem isto, ela não teria saído.
            await pool.query(`update messages set status = 'sent', metadata = metadata - 'queued_reason' where conversation_id = $1`, [c.conversa]);
            await ganhar(c);
          },
          textos: [B(c)],
        },
      ],
    });
    expect(await saidas(c)).toBe(2);
    expect(await naoEnviadas(c)).toEqual([]);
  });

  it("recibo aberto sem mensagem (a voz foi gerada antes): não vale como retomada enviada", async () => {
    const c = await novoCaso();
    await decidir(c);
    await disparar();
    const job = await rodarFila(c.contato, {
      canalReal: true,
      passos: [
        {
          antes: async (id) => {
            await ganhar(c);
            await pool.query(
              `insert into send_ledger (organization_id, contact_id, job_id, seq, body_hash, status) values ($1,$2,$3,1,'h','requested')`,
              [ORG, c.contato, id],
            );
          },
          textos: [A(c)],
        },
      ],
    });
    expect(await saidas(c)).toBe(0);
    expect((await pool.query(`select status from send_ledger where job_id = $1`, [job])).rows).toEqual([{ status: "failed" }]);
    expect(await naoEnviadas(c)).toEqual([NAO_ENVIADA]);
  });

  it("o negócio fechou e uma pessoa mudou o atendimento: a recusa da trava também não alarma", async () => {
    const c = await novoCaso();
    await decidir(c);
    await disparar();
    await pool.query(`update crm_leads set status = 'won', closed_at = now() where id = $1`, [c.negocio]);
    await pool.query(`update conversations set status = 'closed' where id = $1`, [c.conversa]);
    await rodarFila(c.contato);
    expect(enviados).toEqual([]);
    expect(await avisos(c.contato)).toEqual([]);
    expect(await naoEnviadas(c)).toEqual([NAO_ENVIADA]);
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

/**
 * AGENTE ASSISTIDO: a retomada vira uma sugestão, e entre escrevê-la, aprová-la e enviá-la
 * passa tempo. A rota de aprovação roda com o papel e a RLS de quem clica; o envio, com o
 * handler e a borda reais.
 */
describe("a sugestão de uma retomada confere o negócio na aprovação e no envio", () => {
  let respostas: typeof RotaDeRespostas;
  let aprovada: typeof ApprovedReply;
  let comSessao: unknown;

  beforeAll(async () => {
    respostas = await import("@/app/api/v1/ai/replies/[id]/route");
    aprovada = await import("@/lib/agent-engine/agent/approved-reply");
    // Cada consulta como o PostgREST a faria: papel restrito e a identidade de quem clica.
    comSessao = pgComoSupabase({
      query: async (texto: string, valores: unknown[]) => {
        const tx = await pool.connect();
        try {
          await tx.query("begin");
          await tx.query("set local role authenticated");
          await tx.query("select set_config('request.jwt.claims', $1, true)", [
            JSON.stringify({ sub: USUARIO, role: "authenticated", aal: "aal1" }),
          ]);
          const r = await tx.query(texto, valores);
          await tx.query("commit");
          return r;
        } catch (err) {
          await tx.query("rollback");
          throw err;
        } finally {
          tx.release();
        }
      },
    } as unknown as pg.Pool);
    // O envio usa a hora de verdade: sem isto, o teste dependeria do relógio.
    await pool.query(
      `insert into channel_knobs (channel_session_id, organization_id, timezone, window_start_hour, window_end_hour)
       values ($1,$2,'UTC',0,24)`,
      [CANAL, ORG],
    );
  });
  afterAll(() => pool.query(`delete from channel_knobs where channel_session_id = $1`, [CANAL]));
  beforeEach(() => pool.query(`update ai_agents set operation_mode = 'assisted' where id = $1`, [AGENTE]));

  const TEXTO_DO_MOTIVO =
    "A retomada não foi enviada: o negócio foi fechado, excluído ou mudou de contato. Se ainda quiser falar com o cliente, escreva você na conversa.";
  const ganhar = (c: Caso) => pool.query(`update crm_leads set status = 'won', closed_at = now() where id = $1`, [c.negocio]);
  const FECHAMENTOS: Array<[string, (c: Caso) => Promise<unknown>]> = [
    ["ganho", ganhar],
    ["perdido", (c) => pool.query(`update crm_leads set status = 'lost', lost_reason = 'price', closed_at = now() where id = $1`, [c.negocio])],
    ["excluído", (c) => pool.query(`delete from crm_leads where id = $1`, [c.negocio])],
  ];

  interface Sugestao {
    id: string;
    revision: string;
    status: string;
    error_code: string | null;
    original_body: string;
  }
  const sugestao = async (c: Caso) =>
    (
      await pool.query<Sugestao>(
        `select id, revision::text, status, error_code, original_body from ai_reply_drafts where organization_id = $1 and conversation_id = $2`,
        [ORG, c.conversa],
      )
    ).rows[0]!;
  const trabalhosDeEnvio = async (c: Caso) =>
    (
      await pool.query<{ status: string; last_error: string | null }>(
        `select status, last_error from job_queue where organization_id = $1 and contact_id = $2 and kind = 'approved_reply'`,
        [ORG, c.contato],
      )
    ).rows;
  const mensagens = async (c: Caso) =>
    (
      await pool.query<{ body: string }>(
        `select body from messages where organization_id = $1 and conversation_id = $2 and direction = 'outbound'`,
        [ORG, c.conversa],
      )
    ).rows.map((r) => r.body);

  /** A retomada aprovada que virou sugestão, à espera da equipe. */
  async function sugestaoDeRetomada(o: { enquantoEscreve?: (c: Caso) => Promise<unknown> } = {}): Promise<Caso> {
    const c = await novoCaso();
    await decidir(c);
    await disparar();
    await rodarFila(c.contato, { enquantoEscreve: () => o.enquantoEscreve?.(c) ?? Promise.resolve() });
    expect((await sugestao(c)).status).toBe("pending");
    return c;
  }
  /** A resposta comum, que ninguém pediu como retomada. */
  async function sugestaoComum(c: Caso): Promise<void> {
    await pool.query(`select fn_service_begin($1,$2)`, [ORG, c.contato]);
    const { rows } = await pool.query<{ id: string }>(`select id from fn_reply_begin($1,$2,$3,$4,$5)`, [
      ORG, c.conversa, AGENTE, VERSAO, crypto.randomUUID(),
    ]);
    const corpo = `Olá! Respondendo à sua dúvida ${c.contato.slice(0, 8)}.`;
    await pool.query(`update ai_reply_drafts set status = 'pending', original_body = $2, edited_body = $2 where id = $1`, [rows[0]!.id, corpo]);
  }

  async function aprovar(c: Caso, body?: string, action: "approve" | "reject" = "approve") {
    const s = await sugestao(c);
    const antes = mocks.banco;
    mocks.banco = comSessao;
    try {
      const res = await respostas.POST(
        new NextRequest("http://local/x", {
          method: "POST",
          body: JSON.stringify({ action, revision: s.revision, body: body ?? s.original_body }),
        }),
        { params: Promise.resolve({ id: s.id }) },
      );
      const corpo = (await res.json()) as { error?: { code: string; message: string } };
      return { status: res.status, erro: corpo.error };
    } finally {
      mocks.banco = antes;
    }
  }
  async function enviar(c: Caso) {
    const [job] = await m.queue.claimJobs(pool, { workerId: "retomada", maxConcurrency: 1 });
    expect(job).toMatchObject({ kind: "approved_reply", contact_id: c.contato });
    await aprovada.createApprovedReplyHandler({
      crmCfg: { supabase: mocks.banco } as never,
      log: m.logger.createLogger(),
      sleep: async () => {},
    })(job!, pool);
    return job!.id;
  }

  it.each(FECHAMENTOS)("negócio %s antes da aprovação: não sai, e quem aprova lê o motivo", async (nome, fechar) => {
    const c = await sugestaoDeRetomada();
    await fechar(c);
    expect(await aprovar(c)).toEqual({ status: 409, erro: { code: "retomada_sem_negocio", message: TEXTO_DO_MOTIVO } });
    expect(await sugestao(c)).toMatchObject({ status: "failed", error_code: "retomada_sem_negocio" });
    expect(await trabalhosDeEnvio(c)).toEqual([]);
    expect(await naoEnviadas(c)).toEqual(nome === "excluído" ? [] : [NAO_ENVIADA]);
  });

  it("negócio ganho ENQUANTO a IA escreve a sugestão, e a pessoa edita o texto: também não sai", async () => {
    const c = await sugestaoDeRetomada({ enquantoEscreve: ganhar });
    expect((await aprovar(c, "Texto que eu mesma escrevi")).status).toBe(409);
    expect(await trabalhosDeEnvio(c)).toEqual([]);
  });

  it.each(FECHAMENTOS)("negócio %s ENTRE a aprovação e o envio: não sai, sem nova tentativa", async (nome, fechar) => {
    const c = await sugestaoDeRetomada();
    expect((await aprovar(c)).status).toBe(200);
    await fechar(c);
    const job = await enviar(c);
    expect(await mensagens(c)).toEqual([]);
    expect(await recibos(job)).toBe(0);
    expect(await trabalhosDeEnvio(c)).toEqual([{ status: "failed", last_error: "retomada_sem_negocio" }]);
    expect(await sugestao(c)).toMatchObject({ status: "failed", error_code: "retomada_sem_negocio" });
    expect(await avisos(c.contato)).toEqual([]);
    expect(await naoEnviadas(c)).toEqual(nome === "excluído" ? [] : [NAO_ENVIADA]);
  });

  it("negócio aberto: a sugestão, com o texto editado, sai", async () => {
    const c = await sugestaoDeRetomada();
    const texto = `Oi! Texto editado ${c.contato.slice(0, 8)}`;
    expect((await aprovar(c, texto)).status).toBe(200);
    const job = await enviar(c);
    expect(await mensagens(c)).toEqual([texto]);
    expect(await recibos(job)).toBe(1);
    expect(await naoEnviadas(c)).toEqual([]);
  });

  it("sugestão comum, com o negócio do contato já ganho: aprova e sai como sempre", async () => {
    const c = await novoCaso();
    await sugestaoComum(c);
    await ganhar(c);
    expect((await aprovar(c)).status).toBe(200);
    await enviar(c);
    expect(await mensagens(c)).toHaveLength(1);
  });

  it("a retomada encontrou uma resposta comum já à espera: ela continua comum", async () => {
    const c = await novoCaso();
    await decidir(c);
    await sugestaoComum(c);
    await disparar();
    const job = await rodarFila(c.contato);
    // A premissa: o vínculo das 24 h existe, e mesmo assim não é a retomada que a escreveu.
    const { rows } = await pool.query(`select payload->>'reply_draft_id' as v from job_queue where id = $1`, [job]);
    expect(rows[0].v).toBe((await sugestao(c)).id);
    await ganhar(c);
    expect((await aprovar(c)).status).toBe(200);
    await enviar(c);
    expect(await mensagens(c)).toHaveLength(1);
  });

  it("a sugestão serve a dois negócios: um aberto basta para aprovar; com os dois fechados, não sai", async () => {
    const c = await sugestaoDeRetomada();
    const outro = await outroNegocio(c);
    expect((await decidir(outro)).envio_agendado).toBe(true);
    await disparar();
    await rodarFila(c.contato);
    await ganhar(c);
    expect((await aprovar(c)).status).toBe(200);
    await ganhar(outro);
    await enviar(c);
    expect(await mensagens(c)).toEqual([]);
  });

  it("isolamento: a sugestão e a retomada só são lidas dentro da própria empresa", async () => {
    const { retomadasEncerradasDaSugestao } = await import("@/lib/atendimento/negocio-da-retomada");
    const c = await sugestaoDeRetomada();
    await ganhar(c);
    const { id } = await sugestao(c);
    expect(await retomadasEncerradasDaSugestao(pool, { organizationId: ORG, draftId: id })).toHaveLength(1);
    expect(await retomadasEncerradasDaSugestao(pool, { organizationId: OUTRA_ORG, draftId: id })).toEqual([]);

    // Um trabalho de OUTRA empresa apontando para a sugestão comum não a transforma em retomada.
    const comum = await novoCaso();
    await sugestaoComum(comum);
    const s = await sugestao(comum);
    const contatoAlheio = crypto.randomUUID();
    await pool.query(`insert into contacts (id, organization_id, name, phone_number) values ($1,$2,'Alheio','+5511988887777')`, [contatoAlheio, OUTRA_ORG]);
    const { rows } = await pool.query<{ generation_token: string }>(`select generation_token from ai_reply_drafts where id = $1`, [s.id]);
    await pool.query(
      `insert into job_queue (id, organization_id, contact_id, kind, status, payload)
       values ($1,$2,$3,'followup_turn','done', jsonb_build_object('source','reactivation','proposal_id',gen_random_uuid(),'reply_draft_id',$4::text,
         'reply_draft_token',$5::text,'reply_draft_autoria',$5::text))`,
      [crypto.randomUUID(), OUTRA_ORG, contatoAlheio, s.id, rows[0]!.generation_token],
    );
    expect(await retomadasEncerradasDaSugestao(pool, { organizationId: ORG, draftId: s.id })).toEqual([]);
    expect((await aprovar(comum)).status).toBe(200);
  });

  it("a retomada de um negócio foi rejeitada e a de outro escreveu de novo: vale o negócio de quem escreveu", async () => {
    const c = await sugestaoDeRetomada();
    expect((await aprovar(c, undefined, "reject")).status).toBe(200);
    const outro = await outroNegocio(c);
    expect((await decidir(outro)).envio_agendado).toBe(true);
    await disparar();
    await rodarFila(c.contato);
    expect((await sugestao(c)).status).toBe("pending");
    // O primeiro negócio segue aberto, mas o texto que está ali não é dele.
    await ganhar(outro);
    expect((await aprovar(c)).status).toBe(409);
    expect(await naoEnviadas(outro)).toEqual([NAO_ENVIADA]);
    expect(await naoEnviadas(c)).toEqual([]);
  });

  it("nova tentativa do mesmo trabalho: a escrita atrasada da velha não derruba a nova", async () => {
    const c = await novoCaso();
    await decidir(c);
    await disparar();
    const token = async () =>
      (await pool.query<{ t: string }>(`select generation_token as t from ai_reply_drafts where conversation_id = $1`, [c.conversa])).rows[0]!.t;
    let velho = "";
    const job = await rodarFila(c.contato, {
      podeFalhar: true,
      enquantoEscreve: async () => {
        velho = await token();
        throw new Error("o modelo caiu");
      },
    });
    await pool.query(`update job_queue set status = 'pending', run_after = now(), locked_by = null, locked_at = null, attempts = 0 where id = $1`, [job]);
    await rodarFila(c.contato, {
      enquantoEscreve: async () => {
        expect(await token()).not.toBe(velho);
        // O que `generateReplyDraft` da tentativa velha escreveria ao falhar agora.
        const { rowCount } = await pool.query(
          `update ai_reply_drafts set status = 'failed' where conversation_id = $1 and generation_token = $2 and status = 'generating'`,
          [c.conversa, velho],
        );
        expect(rowCount).toBe(0);
      },
    });
    expect((await sugestao(c)).status).toBe("pending");
    await ganhar(c);
    expect((await aprovar(c)).status).toBe(409);
  });

  it("outra pessoa decidiu no meio do clique: o histórico não ganha uma recusa que não houve", async () => {
    const c = await sugestaoDeRetomada();
    await ganhar(c);
    const outra = await pool.connect();
    try {
      await outra.query("begin");
      await outra.query(`update ai_reply_drafts set status = 'dismissed', revision = revision + 1 where conversation_id = $1`, [c.conversa]);
      const clique = aprovar(c);
      // O clique já leu a sugestão como pendente e espera a linha.
      await vi.waitFor(
        async () => {
          const { rows } = await pool.query(
            `select 1 from pg_stat_activity where wait_event_type = 'Lock' and query like 'update ai_reply_drafts set status = ''failed''%'`,
          );
          expect(rows).toHaveLength(1);
        },
        { timeout: 10_000, interval: 50 },
      );
      await outra.query("commit");
      expect(await clique).toMatchObject({ status: 409, erro: { code: "reply_context_stale" } });
    } finally {
      outra.release();
    }
    expect(await naoEnviadas(c)).toEqual([]);
    expect((await sugestao(c)).status).toBe("dismissed");
    expect(mocks.audit).not.toHaveBeenCalledWith(expect.objectContaining({ action: "ai_reply.closed_without_deal" }));
  });

  it("a recusa na aprovação fica na auditoria, com quem clicou", async () => {
    const c = await sugestaoDeRetomada();
    await ganhar(c);
    await aprovar(c);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "ai_reply.closed_without_deal",
        organizationId: ORG,
        actorUserId: USUARIO,
        resourceId: (await sugestao(c)).id,
      }),
    );
  });

  /**
   * A conexão caiu: a mensagem fica retida e quem a manda é o vigia, às vezes horas depois
   * e com o trabalho já concluído. Aqui o envio não tem WAHA configurado, e por isso retém;
   * o vigia é o real, com um WAHA falso.
   */
  describe("a mensagem que esperou a conexão", () => {
    const pedidos: string[] = [];
    const conexao = (status: string) => pool.query(`update channel_sessions set status = $2 where id = $1`, [CANAL, status]);

    beforeEach(async () => {
      pedidos.length = 0;
      await pool.query(`delete from messages where status = 'queued'`);
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        pedidos.push((JSON.parse(String(init?.body)) as { text: string }).text);
        return new Response(JSON.stringify({ id: { id: `3EB0${crypto.randomUUID()}` } }), { status: 201 });
      });
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      await conexao("WORKING");
    });

    /** A conexão volta e o vigia passa. */
    async function vigia(banco: pg.Pool = pool) {
      await conexao("WORKING");
      const { redriveQueued } = await import("@/lib/agent-engine/edge/crm/session-reconciler");
      return redriveQueued(
        banco,
        {
          wahaBaseUrl: "http://waha.local", wahaApiKey: "k", intervalMs: 1000,
          redriveMinAgeMs: 0, redriveBatchSize: 10, redriveSpacingMs: 0,
          agora: () => new Date("2026-12-21T15:00:00Z"),
        },
        m.logger.createLogger(),
      );
    }
    const linhas = async (c: Caso) =>
      (
        await pool.query<{ body: string; status: string; error_code: string | null }>(
          `select body, status, error_code from messages
            where organization_id = $1 and conversation_id = $2 and direction = 'outbound' order by created_at`,
          [ORG, c.conversa],
        )
      ).rows;
    const A = (c: Caso) => `Oi! O pedido ${c.contato.slice(0, 8)} ainda está de pé?`;
    const B = (c: Caso) => `Separei três horários para a visita ${c.negocio.slice(0, 8)}, qual prefere?`;

    /** Retomada automática cujas mensagens ficaram retidas. */
    async function retida(textos: (c: Caso) => string[] = (c) => [A(c)]) {
      await pool.query(`update ai_agents set operation_mode = 'automatic' where id = $1`, [AGENTE]);
      const c = await novoCaso();
      await decidir(c);
      await disparar();
      const job = await rodarFila(c.contato, { canalReal: true, passos: textos(c).map((t) => ({ textos: [t] })) });
      expect((await linhas(c)).map((l) => l.status)).toEqual(textos(c).map(() => "queued"));
      return { c, job };
    }
    /** Sugestão aprovada cuja mensagem ficou retida. */
    async function aprovadaRetida() {
      const c = await sugestaoDeRetomada();
      expect((await aprovar(c)).status).toBe(200);
      const job = await enviar(c);
      expect(await linhas(c)).toMatchObject([{ status: "queued" }]);
      return { c, job };
    }
    /** Mensagem comum da IA, retida, de outro contato. */
    async function comum() {
      const c = await novoCaso();
      const texto = `Resposta comum ${c.contato.slice(0, 8)}`;
      await pool.query(
        `insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via, sent_at, metadata)
         values ($1,$2,$3,$4,'text','outbound','queued',$5,'ai',now(),'{"queued_reason":"channel_session_not_working"}')`,
        [ORG, c.conversa, CANAL, c.contato, texto],
      );
      return texto;
    }
    const encerrada = { status: "failed", error_code: "retomada_sem_negocio" };

    it.each(FECHAMENTOS)("retomada automática, negócio %s na espera: não sai, e o negócio conta o motivo", async (nome, fechar) => {
      const { c } = await retida();
      await fechar(c);
      const texto = await comum();
      expect(await vigia()).toBe(1);
      expect(pedidos).toEqual([texto]);
      expect(await linhas(c)).toMatchObject([encerrada]);
      expect(await naoEnviadas(c)).toEqual(nome === "excluído" ? [] : [NAO_ENVIADA]);
      expect(await avisos(c.contato)).toEqual([]);
    });

    it("sugestão aprovada, negócio ganho na espera: não sai, e a sugestão termina com o motivo", async () => {
      const { c, job } = await aprovadaRetida();
      await ganhar(c);
      await vigia();
      expect(pedidos).toEqual([]);
      expect(await linhas(c)).toMatchObject([encerrada]);
      await pool.query(`update job_queue set run_after = now() where id = $1`, [job]);
      await enviar(c);
      expect(pedidos).toEqual([]);
      expect(await sugestao(c)).toMatchObject({ status: "failed", error_code: "retomada_sem_negocio" });
      expect(await naoEnviadas(c)).toEqual([NAO_ENVIADA]);
    });

    it("sugestão aprovada, o trabalho volta antes do vigia: a linha retida se encerra junto", async () => {
      const { c, job } = await aprovadaRetida();
      await ganhar(c);
      await pool.query(`update job_queue set run_after = now() where id = $1`, [job]);
      await enviar(c);
      expect(await linhas(c)).toMatchObject([encerrada]);
      expect(await sugestao(c)).toMatchObject({ status: "failed", error_code: "retomada_sem_negocio" });
      await vigia();
      expect(pedidos).toEqual([]);
    });

    it("sugestão aprovada cujo trabalho já se encerrou porque a conexão caiu: a linha dela também não sai", async () => {
      const { c, job } = await aprovadaRetida();
      await conexao("STOPPED");
      await pool.query(`update job_queue set run_after = now() where id = $1`, [job]);
      await enviar(c);
      expect(await sugestao(c)).toMatchObject({ status: "stale" });
      expect(await linhas(c)).toMatchObject([{ status: "queued" }]);
      await ganhar(c);
      await vigia();
      expect(pedidos).toEqual([]);
      expect(await linhas(c)).toMatchObject([encerrada]);
      expect(await naoEnviadas(c)).toEqual([NAO_ENVIADA]);
    });

    it("negócio aberto: as duas origens saem, uma vez cada", async () => {
      const { c } = await retida();
      await vigia();
      await pool.query(`update ai_agents set operation_mode = 'assisted' where id = $1`, [AGENTE]);
      const aprovada = await aprovadaRetida();
      await vigia();
      await vigia();
      expect(pedidos).toEqual([A(c), (await sugestao(aprovada.c)).original_body]);
      expect(await naoEnviadas(c)).toEqual([]);
    });

    it("duas mensagens, a primeira já saiu: a segunda não é cortada", async () => {
      const { c } = await retida((x) => [A(x), B(x)]);
      // Como o vigia deixa: a mensagem enviada, o recibo ainda 'queued'.
      await pool.query(`update messages set status = 'sent', metadata = metadata - 'queued_reason' where conversation_id = $1 and body = $2`, [c.conversa, A(c)]);
      await ganhar(c);
      await vigia();
      expect(pedidos).toEqual([B(c)]);
      expect(await naoEnviadas(c)).toEqual([]);
    });

    it("duas mensagens retidas e nenhuma saiu: nenhuma sai, e o motivo entra uma vez", async () => {
      const { c } = await retida((x) => [A(x), B(x)]);
      await ganhar(c);
      await vigia();
      expect(pedidos).toEqual([]);
      expect(await linhas(c)).toMatchObject([encerrada, encerrada]);
      expect(await naoEnviadas(c)).toEqual([NAO_ENVIADA]);
    });

    it("a primeira ficou retida e o negócio fechou no mesmo turno: a segunda não sai nem a primeira depois", async () => {
      await pool.query(`update ai_agents set operation_mode = 'automatic' where id = $1`, [AGENTE]);
      const c = await novoCaso();
      await decidir(c);
      await disparar();
      await rodarFila(c.contato, { canalReal: true, passos: [{ textos: [A(c)] }, { antes: () => ganhar(c), textos: [B(c)] }] });
      expect(await linhas(c)).toMatchObject([{ body: A(c), ...encerrada }]);
      await vigia();
      expect(pedidos).toEqual([]);
      expect(await naoEnviadas(c)).toEqual([NAO_ENVIADA]);
    });

    it("a conferência falhou: a retomada espera a próxima passada, e a mensagem comum sai", async () => {
      const { c } = await retida();
      await ganhar(c);
      const texto = await comum();
      const comFalha = {
        query: (sql: string, valores?: unknown[]) =>
          sql.includes("from crm_lead_reactivations") ? Promise.reject(new Error("banco fora")) : pool.query(sql, valores),
      } as unknown as pg.Pool;
      await vigia(comFalha);
      expect(pedidos).toEqual([texto]);
      expect(await linhas(c)).toMatchObject([{ status: "queued" }]);
      await vigia();
      expect(pedidos).toEqual([texto]);
      expect(await linhas(c)).toMatchObject([encerrada]);
    });
  });
});
