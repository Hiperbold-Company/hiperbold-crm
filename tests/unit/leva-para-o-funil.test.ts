// @vitest-environment node
//
// A TROCA DE FUNIL DOS CAMINHOS AUTOMÁTICOS MOVE O MESMO NEGÓCIO (07/12/2026)
// ─────────────────────────────────────────────────────────────────────────────
//
// Decisão do dono do produto: trocar o funil de um negócio move o MESMO negócio,
// nunca clona e encerra a origem como perdida. A tela já fazia isso; a ação de
// automação `create_or_move_lead` (#992, #2155) e o roteador de intenção ainda
// clonavam por `transfereParaOFunil`. Agora os dois chamam `levaParaOFunil`, que
// entrega ao `moverParaOutroFunilHandler` (a RPC nomeada da migration 1013).
//
// Aqui o handler roda DE VERDADE contra um banco em memória (o mesmo molde de
// `tests/unit/mover-negocio-entre-funis.test.ts`): a fronteira dublada é só o
// client do Supabase. O que se prova:
//
//  1. o negócio é o MESMO (id intacto), nenhum `crm_leads` novo, e o evento é
//     `lead.stage_changed` com `troca_de_funil: true` — não `lead.created`;
//  2. as recusas (não aberto, etapa de outro funil, etapa de fechamento, campo
//     obrigatório da etapa de DESTINO) chegam como `{ ok: false, error }` sem
//     nenhuma RPC;
//  3. a régua da etapa de PERDA da origem (#2303) deixou de valer: a origem não
//     é mais encerrada, então ela não tem o que perguntar;
//  4. O FREIO DE LAÇO: duas regras opostas no MESMO evento (A→B e B→A) não
//     fazem pingue-pongue — a 2ª recusa `lead_already_transferred_in_event` e há
//     UMA RPC só; entre eventos, o `lead.stage_changed` da troca leva
//     `request_id = rule:<id>` e os dois motores não o reprocessam.

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HandlerCtx } from "@/lib/api/handlers/types";

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: vi.fn(() => false),
}));
vi.mock("@/lib/atendimento/origem-automacao", () => ({
  originFromAutomationEvent: async () => null,
}));

type Linha = Record<string, unknown>;
interface Banco {
  tabelas: Record<string, Linha[]>;
  rpcs: Array<{ nome: string; args: Record<string, unknown> }>;
}
let banco: Banco;

/** Um query builder mínimo do supabase-js que APLICA eq/neq/in/order/limit. */
function fakeClient() {
  return {
    from(tabela: string) {
      const filtros: Array<(l: Linha) => boolean> = [];
      let ordem: { col: string; asc: boolean } | null = null;
      let limite: number | null = null;
      const linhas = () => {
        let r = (banco.tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
        if (ordem) {
          const { col, asc } = ordem;
          r = [...r].sort((a, b) => (Number(a[col]) - Number(b[col])) * (asc ? 1 : -1));
        }
        if (limite !== null) r = r.slice(0, limite);
        return r.map((l) => structuredClone(l));
      };
      const q = {
        select: () => q,
        eq: (col: string, v: unknown) => {
          filtros.push((l) => l[col] === v);
          return q;
        },
        neq: (col: string, v: unknown) => {
          filtros.push((l) => l[col] !== v);
          return q;
        },
        in: (col: string, vs: unknown[]) => {
          filtros.push((l) => vs.includes(l[col]));
          return q;
        },
        order: (col: string, o?: { ascending: boolean }) => {
          ordem = { col, asc: o?.ascending ?? true };
          return q;
        },
        limit: (n: number) => {
          limite = n;
          return q;
        },
        maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
        insert: async (row: Linha) => {
          (banco.tabelas[tabela] ??= []).push(row);
          return { error: null };
        },
        then: (ok: (v: { data: Linha[]; error: null }) => unknown) =>
          Promise.resolve({ data: linhas(), error: null }).then(ok),
      };
      return q;
    },
    async rpc(nome: string, args: Record<string, unknown>) {
      banco.rpcs.push({ nome, args });
      if (nome === "fn_mover_negocio_para_outro_funil") {
        const lead = banco.tabelas.crm_leads!.find((l) => l.id === args.p_lead_id)!;
        const etapa = banco.tabelas.crm_stages!.find((s) => s.id === args.p_stage_id)!;
        Object.assign(lead, {
          pipeline_id: etapa.pipeline_id,
          stage_id: etapa.id,
          position_in_stage: args.p_position_in_stage,
          updated_at: `${String(lead.updated_at)}+1`,
        });
      }
      return { data: null, error: null };
    },
  };
}

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => fakeClient() }));

import { getAction } from "@/lib/automation/actions";
import "@/lib/automation/actions/create-or-move-lead";
import { runAutomationForEvent } from "@/lib/automation/engine";
import { fatosDoEvento } from "@/lib/automacoes/gatilhos";
import type { ActionCtx } from "@/lib/automation/types";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { levaParaOFunil } from "@/lib/leads/transfere-para-o-funil";

const ORG = "10140000-0000-4000-8000-000000000001";
const LEAD = "10140000-0000-4000-8000-0000000000a1";
const CONTATO = "10140000-0000-4000-8000-0000000000c1";
const FUNIL_A = "10140000-0000-4000-8000-0000000000f1";
const FUNIL_B = "10140000-0000-4000-8000-0000000000f2";
const FUNIL_C = "10140000-0000-4000-8000-0000000000f3";
const ETAPA_A = "10140000-0000-4000-8000-0000000000e1";
const ETAPA_PERDA_A = "10140000-0000-4000-8000-0000000000e9";
const ETAPA_B1 = "10140000-0000-4000-8000-0000000000b1";
const ETAPA_B2 = "10140000-0000-4000-8000-0000000000b2";
const ETAPA_GANHO_B = "10140000-0000-4000-8000-0000000000b9";
const ETAPA_C1 = "10140000-0000-4000-8000-0000000000c9";
const REGRA_1 = "10140000-0000-4000-8000-000000000d01";
const REGRA_2 = "10140000-0000-4000-8000-000000000d02";

const RAZAO = "Levado para outro funil pela automação";

const ctx: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "webhook_source", id: REGRA_1 },
  requestId: `rule:${REGRA_1}`,
  idioma: "pt-BR",
  serviceOrigin: { kind: "unavailable", reason: "origin_capture_failed" },
};

const exige = (etapa: string) => ({
  fields: [{ key: "concorrente", label: "Concorrente", type: "text", obrigatorio_em: { etapas: [etapa] } }],
});

beforeEach(() => {
  banco = {
    rpcs: [],
    tabelas: {
      crm_leads: [
        {
          id: LEAD,
          organization_id: ORG,
          pipeline_id: FUNIL_A,
          stage_id: ETAPA_A,
          status: "open",
          contact_id: CONTATO,
          title: "Aporte mensal",
          tags: ["intencao-b"],
          custom_fields: {},
          lost_reason: null,
          updated_at: "2026-12-07T10:00:00.000Z",
          created_at: "2026-12-01T10:00:00.000Z",
        },
      ],
      crm_stages: [
        { id: ETAPA_A, organization_id: ORG, pipeline_id: FUNIL_A, name: "Entrada", position: 1000, is_won: false, is_lost: false, is_archived: false },
        { id: ETAPA_PERDA_A, organization_id: ORG, pipeline_id: FUNIL_A, name: "Perdido", position: 9000, is_won: false, is_lost: true, is_archived: false },
        { id: ETAPA_GANHO_B, organization_id: ORG, pipeline_id: FUNIL_B, name: "Ganho", position: 0, is_won: true, is_lost: false, is_archived: false },
        { id: ETAPA_B1, organization_id: ORG, pipeline_id: FUNIL_B, name: "Triagem", position: 1000, is_won: false, is_lost: false, is_archived: false },
        { id: ETAPA_B2, organization_id: ORG, pipeline_id: FUNIL_B, name: "Proposta", position: 2000, is_won: false, is_lost: false, is_archived: false },
        { id: ETAPA_C1, organization_id: ORG, pipeline_id: FUNIL_C, name: "Início", position: 1000, is_won: false, is_lost: false, is_archived: false },
      ],
      crm_pipelines: [
        { id: FUNIL_A, organization_id: ORG, name: "Recepção", is_archived: false, settings: { fields: [] } },
        { id: FUNIL_B, organization_id: ORG, name: "Investimentos", is_archived: false, settings: { fields: [] } },
        { id: FUNIL_C, organization_id: ORG, name: "Consórcio", is_archived: false, settings: { fields: [] } },
      ],
      contacts: [{ id: CONTATO, organization_id: ORG, is_personal: false }],
      crm_lead_activities: [],
    },
  };
});

const lead = () => banco.tabelas.crm_leads!.find((l) => l.id === LEAD)!;
const movimentos = () => banco.rpcs.filter((c) => c.nome === "fn_mover_negocio_para_outro_funil");

describe("levaParaOFunil — o MESMO negócio vai para o outro funil", () => {
  it("id intacto, nenhum negócio novo, e o evento é lead.stage_changed com troca_de_funil (não lead.created)", async () => {
    const r = await levaParaOFunil(fakeClient() as never, ORG, ctx, lead() as never, FUNIL_B, ETAPA_B2, RAZAO);

    expect(r).toMatchObject({ ok: true, lead: { id: LEAD, pipeline_id: FUNIL_B, stage_id: ETAPA_B2, status: "open" } });
    expect(banco.tabelas.crm_leads).toHaveLength(1);
    expect(movimentos()).toHaveLength(1);

    const eventos = banco.rpcs.filter((c) => c.nome === "emit_event");
    expect(eventos.map((e) => e.args.p_event_type)).toEqual(["lead.stage_changed"]);
    expect(eventos[0]!.args.p_payload).toMatchObject({ from_pipeline_id: FUNIL_A, pipeline_id: FUNIL_B, troca_de_funil: true });
    // A linha do tempo diz quem levou: a troca + a razão da automação.
    expect(String(banco.tabelas.crm_lead_activities![0]!.reason)).toBe(
      `Movido do funil Recepção › Entrada para o funil Investimentos › Proposta — ${RAZAO}`,
    );
  });

  it("sem etapa: a primeira ABERTA do destino (a de ganho na posição 0 não conta)", async () => {
    const r = await levaParaOFunil(fakeClient() as never, ORG, ctx, lead() as never, FUNIL_B, null, RAZAO);
    expect(r).toMatchObject({ ok: true, lead: { stage_id: ETAPA_B1 } });
  });

  it("a régua da etapa de PERDA da origem não pergunta mais: a origem não é encerrada (#2303 superado)", async () => {
    banco.tabelas.crm_pipelines![0]!.settings = exige(ETAPA_PERDA_A);
    const r = await levaParaOFunil(fakeClient() as never, ORG, ctx, lead() as never, FUNIL_B, ETAPA_B1, RAZAO);
    expect(r.ok).toBe(true);
    expect(lead().status).toBe("open");
  });
});

describe("levaParaOFunil — recusas viram { ok: false } e NADA é movido", () => {
  it("campo obrigatório da etapa de DESTINO em branco: required_fields_missing (ator da automação não é isento, #2295)", async () => {
    banco.tabelas.crm_pipelines![1]!.settings = exige(ETAPA_B1);
    const r = await levaParaOFunil(fakeClient() as never, ORG, ctx, lead() as never, FUNIL_B, ETAPA_B1, RAZAO);
    expect(r).toEqual({ ok: false, error: "required_fields_missing" });
    expect(movimentos()).toHaveLength(0);
    expect(lead().pipeline_id).toBe(FUNIL_A);
  });

  it("com o campo preenchido, a MESMA troca passa (controle)", async () => {
    banco.tabelas.crm_pipelines![1]!.settings = exige(ETAPA_B1);
    lead().custom_fields = { concorrente: "ACME" };
    const r = await levaParaOFunil(fakeClient() as never, ORG, ctx, lead() as never, FUNIL_B, ETAPA_B1, RAZAO);
    expect(r.ok).toBe(true);
  });

  it("negócio não aberto (no contexto): lead_not_open", async () => {
    const r = await levaParaOFunil(fakeClient() as never, ORG, ctx, { ...lead(), status: "lost" } as never, FUNIL_B, ETAPA_B1, RAZAO);
    expect(r).toEqual({ ok: false, error: "lead_not_open" });
    expect(movimentos()).toHaveLength(0);
  });

  it("encerrado no banco DEPOIS de quem chama ler 'open': o handler recusa na leitura que trava a RPC", async () => {
    const lidoAberto = { ...lead() };
    lead().status = "lost";
    const r = await levaParaOFunil(fakeClient() as never, ORG, ctx, lidoAberto as never, FUNIL_B, ETAPA_B1, RAZAO);
    expect(r).toEqual({ ok: false, error: "lead_not_open" });
    expect(movimentos()).toHaveLength(0);
  });

  it("etapa de OUTRO funil: stage_pipeline_mismatch", async () => {
    const r = await levaParaOFunil(fakeClient() as never, ORG, ctx, lead() as never, FUNIL_B, ETAPA_C1, RAZAO);
    expect(r).toEqual({ ok: false, error: "stage_pipeline_mismatch" });
    expect(movimentos()).toHaveLength(0);
  });

  it("etapa de fechamento: stage_destino_terminal (o handler sozinho aceitaria)", async () => {
    const r = await levaParaOFunil(fakeClient() as never, ORG, ctx, lead() as never, FUNIL_B, ETAPA_GANHO_B, RAZAO);
    expect(r).toEqual({ ok: false, error: "stage_destino_terminal" });
    expect(movimentos()).toHaveLength(0);
  });

  it("falha de LEITURA das etapas LANÇA 500 internal_error — o texto cru do Postgres não vira recusa", async () => {
    const base = fakeClient();
    const cliente = {
      ...base,
      from(tabela: string) {
        if (tabela !== "crm_stages") return base.from(tabela);
        const q: Record<string, unknown> = {};
        for (const m of ["select", "eq", "order"]) q[m] = () => q;
        q.then = (ok: (v: unknown) => unknown) =>
          Promise.resolve({ data: null, error: { message: "relation \"crm_stages\" boom" } }).then(ok);
        return q;
      },
    };
    const r = levaParaOFunil(cliente as never, ORG, ctx, lead() as never, FUNIL_B, ETAPA_B1, RAZAO);
    await expect(r).rejects.toMatchObject({ status: 500, code: "internal_error" });
    expect(movimentos()).toHaveLength(0);
  });

  it("409 lead_stage_changed_concurrent: tenta UMA vez de novo e leva o negócio", async () => {
    const base = fakeClient();
    let chamadas = 0;
    const cliente = {
      ...base,
      rpc: async (nome: string, args: Record<string, unknown>) => {
        if (nome === "fn_mover_negocio_para_outro_funil" && chamadas++ === 0) {
          return { data: null, error: { message: "x", code: "PT409" } };
        }
        return base.rpc(nome, args);
      },
    };
    const r = await levaParaOFunil(cliente as never, ORG, ctx, lead() as never, FUNIL_B, ETAPA_B1, RAZAO);
    expect(r.ok).toBe(true);
    expect(chamadas).toBe(2);
    expect(lead()).toMatchObject({ pipeline_id: FUNIL_B, stage_id: ETAPA_B1 });
  });

  it("409 que VOLTA na 2ª tentativa: recusa definitiva, sem 3ª tentativa", async () => {
    const base = fakeClient();
    let chamadas = 0;
    const cliente = {
      ...base,
      rpc: async () => {
        chamadas++;
        return { data: null, error: { message: "x", code: "PT409" } };
      },
    };
    const r = await levaParaOFunil(cliente as never, ORG, ctx, lead() as never, FUNIL_B, ETAPA_B1, RAZAO);
    expect(r).toEqual({ ok: false, error: "lead_stage_changed_concurrent" });
    expect(chamadas).toBe(2);
    expect(lead().pipeline_id).toBe(FUNIL_A);
  });

  it("falha inesperada da RPC (5xx) LANÇA — não é recusa de negócio", async () => {
    const cliente = { ...fakeClient(), rpc: async () => ({ data: null, error: { message: "x", code: "XX000" } }) };
    await expect(levaParaOFunil(cliente as never, ORG, ctx, lead() as never, FUNIL_B, ETAPA_B1, RAZAO)).rejects.toMatchObject({
      status: 500,
    });
  });
});

// ─── O FREIO DE LAÇO ─────────────────────────────────────────────────────────
//
// O motor (`lib/automation/engine.ts`, `runAutomationForEvent`) entrega o MESMO
// objeto `event` e o MESMO `context` a todas as regras que casaram, em ordem.
// Os casos abaixo reproduzem isso: um `row`, um `context`, duas execuções.
// Sabotagem: tirar `jaLevadoNoEvento` da guarda do ramo `lead.tag_added` deixa
// os dois primeiros vermelhos (duas RPCs, negócio de volta em A ou em C).

describe("freio de laço: duas regras no MESMO evento não fazem pingue-pongue", () => {
  const executor = () => getAction("create_or_move_lead")!;

  function evento(): EventRow {
    return {
      id: "10140000-0000-4000-8000-0000000e0001",
      organization_id: ORG,
      event_type: "lead.tag_added",
      entity_kind: "crm_lead",
      entity_id: LEAD,
      payload: { added_tags: ["intencao-b"] },
      metadata: { request_id: "req-da-tela" },
      created_at: new Date().toISOString(),
    } as unknown as EventRow;
  }

  function ctxDaRegra(ruleId: string, row: EventRow, context: Record<string, unknown>): ActionCtx {
    return { admin: fakeClient() as never, organizationId: ORG, ruleId, ruleName: ruleId, event: row, context, requestId: row.id };
  }

  it("regras OPOSTAS (A→B e B→A): a 2ª recusa lead_already_transferred_in_event; UMA RPC; o negócio fica em B", async () => {
    const row = evento();
    const context: Record<string, unknown> = { lead: { ...lead() } };

    const primeira = await executor().execute(ctxDaRegra(REGRA_1, row, context), { pipeline_id: FUNIL_B, stage_id: ETAPA_B1 });
    const segunda = await executor().execute(ctxDaRegra(REGRA_2, row, context), { pipeline_id: FUNIL_A, stage_id: ETAPA_A });

    expect(primeira).toMatchObject({ status: "success", detail: { moved: LEAD, to_pipeline_id: FUNIL_B } });
    expect(segunda).toMatchObject({ status: "failed", error: "lead_already_transferred_in_event" });
    expect(movimentos()).toHaveLength(1);
    expect(lead()).toMatchObject({ pipeline_id: FUNIL_B, stage_id: ETAPA_B1 });
  });

  it("REENTREGA do evento (objeto novo, negócio já em B relido do banco): a regra oposta B→A não o devolve", async () => {
    const primeiraEntrega = evento();
    const resultado1 = await executor().execute(
      ctxDaRegra(REGRA_1, primeiraEntrega, { lead: { ...lead() } }),
      { pipeline_id: FUNIL_B, stage_id: ETAPA_B1 },
    );
    expect(resultado1).toMatchObject({ status: "success" });
    // O que o motor grava ao fim da regra 1 (`automation_rule_runs`).
    (banco.tabelas.automation_rule_runs ??= []).push({
      organization_id: ORG,
      rule_id: REGRA_1,
      event_id: primeiraEntrega.id,
      status: "success",
      actions_result: [resultado1],
    });

    // Reentrega: OUTRO objeto de evento (o WeakMap não o conhece), mesmo id; o
    // contexto é relido do banco, com o negócio já no funil B.
    const reentrega = evento();
    expect(reentrega).not.toBe(primeiraEntrega);
    const oposta = await executor().execute(
      ctxDaRegra(REGRA_2, reentrega, { lead: { ...lead() } }),
      { pipeline_id: FUNIL_A, stage_id: ETAPA_A },
    );

    expect(oposta).toMatchObject({ status: "failed", error: "lead_already_transferred_in_event" });
    expect(movimentos()).toHaveLength(1);
    expect(lead()).toMatchObject({ pipeline_id: FUNIL_B, stage_id: ETAPA_B1 });
  });

  it("CONTROLE: run de OUTRO evento (ou de falha) não trava a troca", async () => {
    (banco.tabelas.automation_rule_runs ??= []).push(
      { organization_id: ORG, rule_id: REGRA_1, event_id: "outro-evento", status: "success", actions_result: [{ type: "create_or_move_lead", status: "success", detail: { moved: LEAD, to_pipeline_id: FUNIL_B } }] },
      { organization_id: ORG, rule_id: REGRA_1, event_id: evento().id, status: "failed", actions_result: [{ type: "create_or_move_lead", status: "failed", error: "x" }] },
    );
    const r = await executor().execute(
      ctxDaRegra(REGRA_2, evento(), { lead: { ...lead() } }),
      { pipeline_id: FUNIL_B, stage_id: ETAPA_B1 },
    );
    expect(r).toMatchObject({ status: "success" });
  });

  it("regras em CADEIA (A→B e →C): vale a primeira; o negócio não vai a C", async () => {
    const row = evento();
    const context: Record<string, unknown> = { lead: { ...lead() } };

    await executor().execute(ctxDaRegra(REGRA_1, row, context), { pipeline_id: FUNIL_B, stage_id: ETAPA_B1 });
    const segunda = await executor().execute(ctxDaRegra(REGRA_2, row, context), { pipeline_id: FUNIL_C, stage_id: ETAPA_C1 });

    expect(segunda).toMatchObject({ status: "failed", error: "lead_already_transferred_in_event" });
    expect(movimentos()).toHaveLength(1);
    expect(lead().pipeline_id).toBe(FUNIL_B);
  });

  it("um evento NOVO (outro objeto) pode levar de novo — a marca é por evento, não eterna", async () => {
    const context1: Record<string, unknown> = { lead: { ...lead() } };
    await executor().execute(ctxDaRegra(REGRA_1, evento(), context1), { pipeline_id: FUNIL_B, stage_id: ETAPA_B1 });
    const context2: Record<string, unknown> = { lead: { ...lead() } };
    const outra = await executor().execute(ctxDaRegra(REGRA_2, evento(), context2), { pipeline_id: FUNIL_C, stage_id: ETAPA_C1 });

    expect(outra).toMatchObject({ status: "success" });
    expect(movimentos()).toHaveLength(2);
    expect(lead().pipeline_id).toBe(FUNIL_C);
  });

  it("entre eventos: o lead.stage_changed da troca leva request_id rule:<id>, e os DOIS motores não o reprocessam", async () => {
    const row = evento();
    await executor().execute(ctxDaRegra(REGRA_1, row, { lead: { ...lead() } }), { pipeline_id: FUNIL_B, stage_id: ETAPA_B1 });

    const emitido = banco.rpcs.find((c) => c.nome === "emit_event")!;
    expect((emitido.args.p_metadata as Linha).request_id).toBe(`rule:${REGRA_1}`);

    const derivado = {
      id: "10140000-0000-4000-8000-0000000e0002",
      organization_id: ORG,
      event_type: emitido.args.p_event_type,
      entity_kind: emitido.args.p_entity_kind,
      entity_id: emitido.args.p_entity_id,
      payload: emitido.args.p_payload,
      metadata: emitido.args.p_metadata,
      created_at: new Date().toISOString(),
    } as unknown as EventRow;
    // O motor das regras sai antes de qualquer leitura.
    await expect(runAutomationForEvent(fakeClient() as never, derivado)).resolves.toMatchObject({
      status: "skipped",
      detail: "caused_by_rule",
    });
    // O motor das automações (0986) não tira fato de gatilho nenhum dele.
    expect(fatosDoEvento(derivado)).toEqual([]);
  });
});
