/**
 * A mensagem que chega ANTES de a espera estacionar (oficial #5752 e #5759).
 *
 * O avanço para um `wait` grava `next_eval_at = agora`, e até o 1º tick a
 * inscrição fica `active`: a reatividade consegue gravar um `inbound_woke` numa
 * espera que ainda não começou. Dois casos opostos cabem ali:
 *  - o contato mandou duas mensagens seguidas e a primeira acabou de ser
 *    classificada (`ai_classified` no passo anterior): a segunda é a mesma
 *    conversa, e cortar a espera de dias mandaria o próximo passo na hora;
 *  - o passo anterior foi um envio (`action_sent`): é resposta, e corta.
 *
 * Aqui também mora a quantidade do nó `repeat`, que lia a resposta com o
 * `updated_at` da inscrição como piso (ver o último describe).
 */
import { describe, expect, it, vi } from "vitest";

import { avancarEnrollmentAtivo, type AdminClient, type TickDeps } from "./engine";
import { waitConfigSchema, type FlowGraph, type FlowNode } from "./graph-schema";
import { processNode, type EnrollmentEventRef, type EnrollmentRow } from "./node-handlers";

const AGORA = new Date("2026-12-03T17:01:37.000Z");
const DOIS_DIAS = 2 * 24 * 60 * 60 * 1000;

const sempre = (source: string, target: string) => ({
  id: `${source}-${target}`,
  source,
  target,
  priority: 0,
  condition: { type: "always" as const },
});

const GRAFO = {
  nodes: [
    { id: "classificar", type: "ai_classify", config: { branches: [], grace_timeout_ms: 0 } },
    { id: "msg-1", type: "action", config: { mode: "text", body: "Oi!" } },
    { id: "espera", type: "wait", config: { mode: "fixed", duration_ms: DOIS_DIAS } },
    { id: "msg-2", type: "action", config: { mode: "text", body: "Voltando aqui" } },
  ],
  edges: [sempre("espera", "msg-2")],
} as unknown as FlowGraph;

function inscricao(no: string, passos: number): EnrollmentRow {
  return {
    id: "enr-1",
    organization_id: "org-1",
    pointer_id: "ptr-1",
    version_id: "ver-1",
    contact_id: "contact-1",
    conversation_id: null,
    current_node_id: no,
    status: "active",
    next_eval_at: AGORA.toISOString(),
    claimed_until: null,
    attempts: 0,
    max_attempts: 5,
    last_error: null,
    steps_taken: passos,
    outcome: null,
    cancel_reason: null,
    started_at: "2026-12-03T16:00:00.000Z",
    completed_at: null,
    updated_at: AGORA.toISOString(),
  };
}

const evento = (no: string, sufixo: string, tipo: string, payload: Record<string, unknown> = {}): EnrollmentEventRef => ({
  node_id: no,
  idempotency_key: `${no}:${sufixo}`,
  event_type: tipo,
  payload,
});

/** Um passo do motor de verdade; devolve o último patch gravado na inscrição. */
async function umPasso(
  grafo: FlowGraph,
  enrollment: EnrollmentRow,
  eventos: EnrollmentEventRef[],
  resposta?: { body: string; sent_at: string },
): Promise<Record<string, unknown>> {
  const gravados: Array<Record<string, unknown>> = [];
  const chaves = new Set(eventos.map((e) => e.idempotency_key));
  const db = {
    loadFlowGraph: vi.fn(async () => grafo),
    loadLeadFacts: vi.fn(async () => ({ lead_stage: null, tags: [] })),
    loadEnrollmentEvents: vi.fn(async () => eventos),
    loadFlowPointerName: vi.fn(async () => null),
    loadLastInboundBody: vi.fn(async (_o: string, _c: string, _v: string | null, naoAntesDe?: string | null) =>
      resposta && (!naoAntesDe || resposta.sent_at >= naoAntesDe) ? resposta.body : null,
    ),
    insertEnrollmentEvent: vi.fn(async (e: { idempotency_key: string }) => {
      if (chaves.has(e.idempotency_key)) return { inserted: false };
      chaves.add(e.idempotency_key);
      return { inserted: true };
    }),
    updateEnrollment: vi.fn(async (_id: string, _org: string, patch: Record<string, unknown>) => {
      gravados.push(patch);
    }),
  } as unknown as AdminClient;
  const deps: TickDeps = { db, clock: () => AGORA, enqueueJob: async () => {} };
  await avancarEnrollmentAtivo(deps, enrollment);
  return gravados.at(-1)!;
}

describe("mensagem que chega antes de a espera estacionar", () => {
  const wake = evento("espera", "4:wake", "inbound_woke");

  it("segunda mensagem da rajada que acabou de ser classificada: a espera dura o tempo configurado", async () => {
    const patch = await umPasso(GRAFO, inscricao("espera", 4), [evento("classificar", "3", "ai_classified"), wake]);
    expect(patch).toMatchObject({
      current_node_id: "espera",
      status: "active",
      next_eval_at: new Date(AGORA.getTime() + DOIS_DIAS).toISOString(),
    });
  });

  it("resposta ao envio do passo anterior: corta a espera na hora", async () => {
    const patch = await umPasso(GRAFO, inscricao("espera", 4), [
      // Uma classificação mais ANTIGA não conta: só o passo anterior decide.
      evento("classificar", "1", "ai_classified"),
      evento("msg-1", "3", "action_sent"),
      wake,
    ]);
    expect(patch).toMatchObject({ current_node_id: "msg-2", next_eval_at: AGORA.toISOString() });
  });

  it("trilha sem o passo anterior: corta, como sempre", async () => {
    const patch = await umPasso(GRAFO, inscricao("espera", 4), [wake]);
    expect(patch).toMatchObject({ current_node_id: "msg-2" });
  });

  it("resposta durante a espera que veio da classificação: corta", async () => {
    const patch = await umPasso(GRAFO, inscricao("espera", 5), [
      evento("classificar", "3", "ai_classified"),
      evento("espera", "4", "wait_started"),
      evento("espera", "5:wake", "inbound_woke"),
    ]);
    expect(patch).toMatchObject({ current_node_id: "msg-2" });
  });
});

describe("as esperas próprias das automações não mudam", () => {
  const modos: Array<{ config: Record<string, unknown>; esperado: Record<string, unknown> }> = [
    {
      config: { mode: "delay", duration_s: 90 },
      esperado: { kind: "wait", next_eval_at: new Date(AGORA.getTime() + 90_000) },
    },
    {
      config: { mode: "until_time", when: "tomorrow", time: "09:00" },
      esperado: { kind: "wait", next_eval_at: new Date("2026-12-04T12:00:00.000Z") },
    },
    {
      config: { mode: "until_date_field", field_key: "visita", offset_days: 0, time: "09:00" },
      esperado: { kind: "wait", next_eval_at: new Date("2026-12-10T12:00:00.000Z") },
    },
    {
      config: { mode: "until_reply", timeout_ms: 3_600_000 },
      esperado: {
        kind: "wait",
        next_eval_at: new Date(AGORA.getTime() + 3_600_000),
        wake_status: "waiting_reply",
      },
    },
  ];

  it.each(modos)("$config.mode: o wake e a classificação anterior não alteram o resultado", ({ config, esperado }) => {
    const node = {
      id: "w",
      type: "wait",
      label: "Esperar",
      position: { x: 0, y: 0 },
      config: waitConfigSchema.parse(config),
    } as FlowNode;
    for (const sinais of [{}, { wokeEarly: true }, { wokeEarly: true, continuacaoDaClassificacao: true }]) {
      const r = processNode({
        node,
        edges: [sempre("w", "fim")],
        enrollment: inscricao("w", 4),
        lead: { lead_stage: null, tags: [], fuso: "America/Sao_Paulo", custom_fields: { visita: "2026-12-10" } },
        clock: () => AGORA,
        waitElapsed: false,
        espera: { aguardando: false, prazo: null, novasTentativas: 0 },
        ...sinais,
      } as never);
      expect(r, JSON.stringify(sinais)).toEqual(esperado);
    }
  });
});

describe("a quantidade do nó de repetição", () => {
  // `fn_followup_patch` grava o `updated_at` do passo (migration 1284): quando a
  // inscrição chega ao `repeat`, ele já é posterior à resposta que a trouxe.
  const GRAFO_REPEAT = {
    nodes: [
      { id: "quantos", type: "match_reply", config: { branches: [], grace_timeout_ms: 3_600_000 } },
      { id: "voltas", type: "repeat", config: { max_count: 5 } },
      { id: "corpo", type: "action", config: { mode: "text", body: "volta {{volta}}" } },
      { id: "nao-entendi", type: "action", config: { mode: "text", body: "não entendi" } },
    ],
    edges: [
      { id: "b", source: "voltas", target: "corpo", priority: 0, condition: { type: "branch", branch_id: "body" } },
      sempre("voltas", "nao-entendi"),
    ],
  } as unknown as FlowGraph;
  const ESTACIONOU = Date.parse("2026-12-03T17:00:00.000Z");
  const trilha = [
    evento("quantos", "2", "wait_started", { next_eval_at: new Date(ESTACIONOU + 3_600_000).toISOString() }),
    evento("quantos", "3", "node_advanced"),
  ];

  it("lê a resposta dada à pergunta, mesmo com o `updated_at` já depois dela", async () => {
    const patch = await umPasso(GRAFO_REPEAT, inscricao("voltas", 4), trilha, {
      body: "3",
      sent_at: "2026-12-03T17:01:30.000Z",
    });
    expect(patch).toMatchObject({ current_node_id: "corpo" });
  });

  it("controle: número anterior à pergunta não vale como quantidade", async () => {
    const patch = await umPasso(GRAFO_REPEAT, inscricao("voltas", 4), trilha, {
      body: "3",
      sent_at: "2026-12-03T16:59:00.000Z",
    });
    expect(patch).toMatchObject({ current_node_id: "nao-entendi" });
  });
});
