/**
 * `_lead_id` da execução vai para `loadLeadFacts`, que o compara com
 * `crm_leads.id` (uuid). Um valor que não é uuid fazia o passo falhar por erro
 * de tipo no banco, e a execução entrava em backoff até virar `dead`. O motor
 * passa o id só quando ele tem forma de uuid; senão, cai no comportamento
 * documentado (o card mais recente do contato, `leadId` nulo).
 */
import { describe, expect, it, vi } from "vitest";

import { avancarEnrollmentAtivo, type AdminClient, type TickDeps } from "./engine";
import type { FlowGraph } from "./graph-schema";
import type { EnrollmentEventRef, EnrollmentRow } from "./node-handlers";

const NOW = new Date("2026-10-10T18:01:00.000Z");
const DISPARO = "2026-10-10T18:00:01.959Z";
const NEGOCIO = "0986cccc-0000-4000-8000-0000000000aa";

const GRAFO = {
  nodes: [
    { id: "trigger-1", type: "trigger", config: { kind: "manual" } },
    {
      id: "wait-3",
      type: "wait",
      config: { mode: "fixed", duration_ms: 86_400_000, immune_to_reply: true },
    },
    { id: "action-4", type: "action", config: { mode: "text", body: "retome o contato" } },
    { id: "end-5", type: "end", config: { outcome: "exhausted" } },
  ],
  edges: [
    { id: "e1", source: "trigger-1", target: "wait-3", priority: 0, condition: { type: "always" } },
    { id: "e2", source: "wait-3", target: "action-4", priority: 0, condition: { type: "always" } },
    { id: "e3", source: "action-4", target: "end-5", priority: 0, condition: { type: "always" } },
  ],
} as unknown as FlowGraph;

const EVENTOS: EnrollmentEventRef[] = [
  {
    node_id: "wait-3",
    idempotency_key: "wait-3:2",
    event_type: "wait_started",
    payload: { wake_status: "dormente", next_eval_at: DISPARO },
  },
];

function inscricao(vars: Record<string, unknown>): EnrollmentRow {
  return {
    id: "enr-1",
    organization_id: "org-1",
    pointer_id: "ptr-1",
    version_id: "ver-1",
    contact_id: "contact-1",
    conversation_id: "conv-1",
    current_node_id: "wait-3",
    status: "dormente",
    next_eval_at: DISPARO,
    claimed_until: null,
    attempts: 0,
    max_attempts: 5,
    last_error: null,
    steps_taken: 3,
    outcome: null,
    cancel_reason: null,
    started_at: "2026-10-09T17:57:03.000Z",
    completed_at: null,
    updated_at: NOW.toISOString(),
    vars,
  };
}

function montarDb() {
  const loadLeadFacts = vi.fn(async () => ({ lead_stage: null, tags: [] }));
  const db = {
    assertAgenda: vi.fn(async () => undefined),
    assertServiceBoundary: vi.fn(async () => undefined),
    loadFlowGraph: vi.fn(async () => GRAFO),
    loadLeadFacts,
    loadEnrollmentEvents: vi.fn(async () => EVENTOS),
    loadFlowPointerName: vi.fn(async () => "Fluxo de retorno"),
    insertEnrollmentEvent: vi.fn(async () => ({ inserted: true })),
    updateEnrollment: vi.fn(async () => undefined),
    insertDeadInboxItem: vi.fn(async () => undefined),
  } as unknown as AdminClient;
  return { db, loadLeadFacts };
}

async function negocioPedido(vars: Record<string, unknown>): Promise<unknown> {
  const { db, loadLeadFacts } = montarDb();
  const deps: TickDeps = { db, clock: () => NOW, enqueueJob: async () => {} };
  await avancarEnrollmentAtivo(deps, inscricao(vars));
  expect(loadLeadFacts).toHaveBeenCalled();
  const chamada = loadLeadFacts.mock.calls[0] as unknown as unknown[];
  return chamada[3];
}

describe("o negócio da execução só vai para loadLeadFacts com forma de uuid", () => {
  it("uuid válido passa como está", async () => {
    expect(await negocioPedido({ _lead_id: NEGOCIO })).toBe(NEGOCIO);
  });

  it.each([["x"], ["123"], ["0986cccc-0000-4000-8000"], [`${NEGOCIO}'; drop table x;--`]])(
    "valor que não é uuid (%s) vira nulo: card mais recente do contato",
    async (valor) => {
      expect(await negocioPedido({ _lead_id: valor })).toBeNull();
    },
  );

  it("sem _lead_id, continua nulo", async () => {
    expect(await negocioPedido({})).toBeNull();
  });
});
