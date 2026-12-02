/**
 * O ENVIO FIXO DO FOLLOW-UP SEGUE A RÉGUA DO FOLLOW-UP, NÃO A DO TURNO.
 *
 * Decisão do fork (`lib/followup/pessoa-no-comando-no-turno.ts`): a atribuição
 * pelo RODÍZIO não cala o follow-up — vetar por dono humano sem silêncio pararia
 * o follow-up de toda empresa que usa rodízio. Quem cala é `isLeadInHandoff`
 * (force_human, sempre-humano, contato interno, silêncio em vigor), real aqui; o
 * pool é um dublê de SQL. Calado, o passo volta `skipped` (a régua segue),
 * nunca `blocked`.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { JobRow } from "@/lib/agent-engine/queue/queue";

const runBeforeSend = vi.fn(async (args: Record<string, unknown>) => {
  await (args.send as (b: string) => Promise<unknown>)(args.body as string);
  return { status: "sent", outcome: { kind: "sent" }, trace: [] };
});
vi.mock("@/lib/agent-engine/guardrails/before-send", () => ({ runBeforeSend }));
vi.mock("@/lib/agent-engine/edge/crm/get-lead-context", () => ({
  getLeadContext: vi.fn(async () => ({
    ok: true,
    context: { contact: { is_blocked: false } },
    lgpd: { isAnonymized: false, isProspecting: false, legalBasis: {} },
  })),
}));
vi.mock("@/lib/agent-engine/agent/inbound-turn", async (original) => ({
  ...(await original<typeof import("@/lib/agent-engine/agent/inbound-turn")>()),
  runAgentTurn: vi.fn(async () => undefined),
}));
vi.mock("@/lib/agent-engine/edge/crm/send-ledger", () => ({
  resultadoDoEnvioDoFollowup: vi.fn(async () => ({ kind: "sent" })),
}));

let estado = "active";
let dono: "user" | "ai" | null = "user";
let handoff = false;
type Desfecho = { kind: "adiada"; ate: Date } | { kind: "cancelada" } | null;
const aplicarPessoaNoComandoAoTurno = vi.fn(async (_pool: unknown, _alvo: unknown, _agora: unknown): Promise<Desfecho> => null);
vi.mock("@/lib/followup/pessoa-no-comando-no-turno", () => ({ aplicarPessoaNoComandoAoTurno }));

const ORG = "org-1";
const LEAD = "lead-1";
const CONVERSA = "conversa-1";
const INSCRICAO = "11111111-1111-4111-8111-111111111111";
const NO = "passo";
const boundary = {
  organization_id: ORG,
  contact_id: LEAD,
  conversation_id: CONVERSA,
  service_revision: 1,
  demanda_id: null,
  demanda_revision: null,
};

function job(purpose = "send_message"): JobRow {
  return {
    id: "job-1",
    organization_id: ORG,
    contact_id: LEAD,
    kind: "followup_turn",
    source_event_id: null,
    payload: {
      followup_enrollment_id: INSCRICAO,
      node_id: NO,
      source_step_key: `${NO}:1`,
      purpose,
      fixed_body: "Oi! Passando para retomar.",
      service_boundary: boundary,
    },
    status: "running",
    priority: 0,
    run_after: new Date(),
    attempts: 1,
    max_attempts: 3,
    last_error: null,
    locked_by: "w1",
    locked_at: new Date(),
    created_at: new Date(),
  } as JobRow;
}

let inserts: string[] = [];
let crons: Array<{ next_run_at: unknown }> = [];
function fakePool() {
  const query = vi.fn(async (sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> => {
    if (/insert into followup_enrollment_events/.test(sql)) {
      inserts.push(sql);
      return { rows: [] };
    }
    if (/insert into cron_jobs/.test(sql)) {
      const linha = { next_run_at: params?.[8] };
      crons.push(linha);
      return { rows: [linha] };
    }
    // A régua REAL do follow-up (`isLeadInHandoff`).
    if (sql.includes("as handoff")) return { rows: [{ handoff }] };
    // O dono da conversa — que esta régua NÃO lê (o rodízio atribui sem silêncio).
    if (sql.includes("select v.assignee_kind")) return { rows: [{ assignee_kind: dono }] };
    if (sql.includes("d.fechada_em::text")) return { rows: [{ ...boundary, status: "open", demanda_fechada_em: null }] };
    if (/from conversations/.test(sql)) return { rows: [{ id: CONVERSA, channel_session_id: "canal-1", archived_at: null }] };
    if (/from followup_enrollments/.test(sql) && !/left join ai_agents/.test(sql))
      return { rows: [{ current_node_id: NO, status: estado }] };
    return { rows: [] };
  });
  return { query } as never;
}

function deps() {
  const send = vi.fn(async () => ({ ok: true }));
  const completeFollowupTurn = vi.fn(async (_pool: unknown, _input: unknown) => undefined);
  const d = {
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    crmCfg: {},
    llmCfg: {},
    knobs: {},
    channel: () => ({ send }),
    completeFollowupTurn,
  } as never;
  return { d, send, completeFollowupTurn };
}

let criarHandler: typeof import("@/lib/agent-engine/agent/followup-turn").createFollowupTurnHandler;
beforeAll(async () => {
  ({ createFollowupTurnHandler: criarHandler } = await import("@/lib/agent-engine/agent/followup-turn"));
}, 60_000);

beforeEach(() => {
  estado = "active";
  dono = "user";
  handoff = false;
  inserts = [];
  crons = [];
  runBeforeSend.mockClear();
  aplicarPessoaNoComandoAoTurno.mockReset();
  aplicarPessoaNoComandoAoTurno.mockImplementation(async () => null);
});

describe("envio fixo do follow-up e a pessoa responsável", () => {
  // SABOTAGEM: trocar `isLeadInHandoff` por `iaVetadaNoEnvio` no envio fixo → o rodízio cala o follow-up.
  it("⭐ dono humano posto pelo rodízio, sem silêncio: o follow-up SAI", async () => {
    const { d, completeFollowupTurn } = deps();
    await criarHandler(d)(job(), fakePool(), { workerId: "w1" });
    expect(runBeforeSend, "o rodízio calou o follow-up").toHaveBeenCalledTimes(1);
    expect(completeFollowupTurn.mock.calls[0]![1]).toMatchObject({ result: { kind: "sent" } });
  });

  it("silêncio em vigor ou force_human: nada sai e o passo volta `skipped`", async () => {
    handoff = true;
    const { d, send, completeFollowupTurn } = deps();
    await criarHandler(d)(job(), fakePool(), { workerId: "w1" });
    expect(runBeforeSend).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(completeFollowupTurn.mock.calls[0]![1]).toMatchObject({
      enrollmentId: INSCRICAO,
      nodeId: NO,
      result: { kind: "skipped" },
    });
  });
});
