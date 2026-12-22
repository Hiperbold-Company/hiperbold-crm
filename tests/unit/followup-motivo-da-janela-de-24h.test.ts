/**
 * O MOTIVO DO CANCELAMENTO DIZ QUE FOI A JANELA DE 24 HORAS.
 *
 * No canal oficial, texto livre não sai com a janela de 24 h fechada (veto
 * `messaging_window_closed`). O passo COM mídia já dizia isso no dossiê; o de
 * texto puro e o escrito pela IA encerravam a inscrição com frases genéricas, e
 * a equipe não descobria que bastava um modelo aprovado no passo.
 *
 * O turno é o de verdade (`createFollowupTurnHandler`); a cadeia de envio e o
 * laço da IA são dublês, e nada aqui usa Postgres real. A inscrição continua
 * encerrando nas mesmas situações: aqui só se confere o motivo.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { JobRow } from "@/lib/agent-engine/queue/queue";

const { veto } = vi.hoisted(() => ({ veto: { code: "messaging_window_closed" } }));
vi.mock("@/lib/agent-engine/guardrails/before-send", async (original) => ({
  ...(await original<typeof import("@/lib/agent-engine/guardrails/before-send")>()),
  runBeforeSend: vi.fn(async () => ({ status: "vetoed", code: veto.code, reason: "vetado", trace: [] })),
}));
vi.mock("@/lib/agent-engine/agent/human-handoff", () => ({ isLeadInHandoff: vi.fn(async () => false) }));
vi.mock("@/lib/agent-engine/edge/crm/get-lead-context", () => ({
  getLeadContext: vi.fn(async () => ({
    ok: true,
    context: { contact: { is_blocked: false } },
    lgpd: { isAnonymized: false, isProspecting: false, legalBasis: {} },
  })),
}));

// O laço da IA não roda: nada sai, e o `send_ledger` fica sem linha para o job.
vi.mock("@/lib/agent-engine/agent/inbound-turn", async (original) => ({
  ...(await original<typeof import("@/lib/agent-engine/agent/inbound-turn")>()),
  runAgentTurn: vi.fn(async () => undefined),
}));

const DA_JANELA = /janela de 24 horas.*modelo aprovado/;
const AGORA = new Date("2026-11-30T15:00:00Z"); // segunda, 12h em São Paulo
const boundary = {
  organization_id: "org-1",
  contact_id: "lead-1",
  conversation_id: "conversa-1",
  service_revision: 1,
  demanda_id: null,
  demanda_revision: null,
};

const jobDeTexto = {
  id: "job-1",
  organization_id: "org-1",
  contact_id: "lead-1",
  kind: "followup_turn",
  source_event_id: null,
  payload: {
    followup_enrollment_id: "11111111-1111-4111-8111-111111111111",
    node_id: "a1",
    purpose: "send_message",
    fixed_body: "Oi! Ainda quer seguir com o orçamento?",
    service_boundary: boundary,
  },
  status: "running",
  priority: 0,
  run_after: AGORA,
  attempts: 1,
  max_attempts: 3,
  last_error: null,
  locked_by: "w1",
  locked_at: AGORA,
  created_at: AGORA,
} as JobRow;
/** O mesmo passo sem corpo fixo: quem escreve é a IA. */
const jobDaIa = { ...jobDeTexto, payload: { ...(jobDeTexto.payload as Record<string, unknown>), fixed_body: undefined, prompt_hint: "Retome o orçamento" } } as JobRow;

/** Pool mínimo do turno: canal oficial, cliente sem escrever há 30 h. */
function poolDoTurno() {
  const query = vi.fn(async (sql: string): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number }> => {
    if (sql.includes("d.fechada_em::text")) return { rows: [{ ...boundary, status: "open", demanda_fechada_em: null }] };
    if (/from channel_sessions s/.test(sql)) {
      return { rows: [{ provider: "meta_cloud", last_inbound_at: new Date(AGORA.getTime() - 30 * 3_600_000) }] };
    }
    if (/from conversations/.test(sql)) {
      return { rows: [{ id: "conversa-1", channel_session_id: "canal-1", archived_at: null }] };
    }
    if (sql.includes("select current_node_id, status from followup_enrollments")) {
      return { rows: [{ current_node_id: "a1", status: "active" }], rowCount: 1 };
    }
    if (/from before_send_traces/.test(sql)) return { rows: [{ vetoed_code: veto.code }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  return { query } as never;
}

let criarHandler: typeof import("@/lib/agent-engine/agent/followup-turn").createFollowupTurnHandler;
beforeAll(async () => {
  ({ createFollowupTurnHandler: criarHandler } = await import("@/lib/agent-engine/agent/followup-turn"));
}, 60_000);
beforeEach(() => {
  veto.code = "messaging_window_closed";
});

async function desfecho(job: JobRow) {
  const completeFollowupTurn = vi.fn(async (..._args: unknown[]) => undefined);
  await criarHandler({
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    clock: () => AGORA,
    crmCfg: {},
    llmCfg: {},
    knobs: {},
    channel: () => ({ send: vi.fn() }),
    completeFollowupTurn,
  } as never)(job, poolDoTurno(), { workerId: "w1" });
  expect(completeFollowupTurn).toHaveBeenCalledOnce();
  return (completeFollowupTurn.mock.calls[0]![1] as { result: unknown }).result;
}

describe.each([
  { passo: "texto fixo", job: jobDeTexto, generico: "O envio foi recusado pelas regras do atendimento." },
  {
    passo: "mensagem escrita pela IA",
    job: jobDaIa,
    generico: "O assistente concluiu este passo sem enviar uma mensagem. Revise o próximo passo.",
  },
])("passo de $passo que não saiu", ({ job, generico }) => {
  it("vetado pela janela de 24 h: encerra dizendo que foi a janela", async () => {
    expect(await desfecho(job)).toEqual({ kind: "skipped", reason: expect.stringMatching(DA_JANELA) });
  });

  it("vetado por outra regra: continua com o texto de sempre", async () => {
    veto.code = "opted_out";
    expect(await desfecho(job)).toEqual({ kind: "skipped", reason: generico });
  });
});
