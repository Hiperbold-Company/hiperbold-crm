/**
 * Etiquetas EFETIVAS do negócio — parte 1 de 4 da unificação das etiquetas no
 * contato (migration 1180). Mede as costuras de LEITURA em TypeScript:
 *
 *   - a soma contato + negócio, normalizada, e o negócio sem contato;
 *   - os carregadores (fatos da automação por `pg`, GET de negócio) entregam a soma;
 *   - as comparações passam pela régua `normalizarTag` nos dois lados
 *     ("Meta_ads" x "meta_ads", "Quente" x "quente", etiqueta de 41 a 60 letras);
 *   - o quadro guarda a coluna crua para quem EDITA (`tags_do_negocio`).
 *
 * O espelho em SQL (`tags_efetivas`) é medido em
 * `tests/invariants/etiquetas-efetivas-u1.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { getLeadHandler } from "@/app/api/v1/leads/_handler";
import { mesclaNoQuadro } from "@/hooks/kanban/useUpdateLead";
import { carregarFatosDaAutomacaoPg } from "@/lib/automacoes/carregar-fatos-pg";
import { avaliarRegraNova } from "@/lib/automacoes/condicoes";
import { casaGatilho, mesmaTag } from "@/lib/automacoes/gatilhos";
import type { FatosDaAutomacao } from "@/lib/automacoes/fatos";
import { etiquetasEfetivas } from "@/lib/contacts/etiquetas-efetivas";
import { processNode, type EnrollmentRow, type LeadFacts } from "@/lib/followup/node-handlers";
import type { FlowEdge, FlowNode } from "@/lib/followup/graph-schema";
import { buildCardInput } from "@/lib/kanban/card-state";
import type { Lead } from "@/lib/types/leads";

const ORG = "00000000-0000-4000-8000-0000000000a1";
const CONTATO = "00000000-0000-4000-8000-0000000000c1";
const NEGOCIO = "00000000-0000-4000-8000-0000000000d1";

describe("etiquetasEfetivas", () => {
  it("soma contato + negócio, contato primeiro, normalizada e sem repetir", () => {
    expect(etiquetasEfetivas(["vip", "Indicação"], [" VIP ", "Meta_Ads", ""])).toEqual([
      "vip",
      "indicação",
      "meta_ads",
    ]);
  });

  it("negócio sem contato: só as do negócio, normalizadas", () => {
    expect(etiquetasEfetivas(null, ["Quente", "quente "])).toEqual(["quente"]);
    expect(etiquetasEfetivas(undefined, undefined)).toEqual([]);
  });

  it("corta em 40, a mesma régua da etiqueta do contato", () => {
    const longa = "a".repeat(55);
    expect(etiquetasEfetivas([], [longa])).toEqual(["a".repeat(40)]);
  });
});

describe("condição de etiqueta do negócio (fatos pelo adaptador pg)", () => {
  function pool(contato: { tags: string[] } | null, negocios: Array<{ id: string; tags: string[] | null }>) {
    return {
      query: async (sql: string) => {
        if (/from contacts/.test(sql)) {
          return {
            rows: contato
              ? [{ id: CONTATO, name: "Ana", email: null, phone_number: null, birthdate: null, tags: contato.tags, custom_fields: {}, source_metadata: null, carteira_user_id: null }]
              : [],
          };
        }
        if (/from crm_leads/.test(sql)) {
          return {
            rows: negocios.map((n) => ({
              id: n.id, title: "N", pipeline_id: "p", stage_id: "s", status: "open", value_cents: null,
              owner_user_id: null, source: "manual", tags: n.tags, expected_close_date: null,
              custom_fields: {}, lost_reason: null,
            })),
          };
        }
        return { rows: [] };
      },
    } as never;
  }

  it("os fatos guardam as caixas cruas (o bloco de etiqueta grava a partir delas)", async () => {
    const fatos = await carregarFatosDaAutomacaoPg(pool({ tags: ["vip"] }, [{ id: NEGOCIO, tags: ["Quente"] }]), ORG, CONTATO, {});
    expect(fatos.negocio?.tags).toEqual(["Quente"]);
    expect(fatos.contato?.tags).toEqual(["vip"]);
  });

  it("condição de etiqueta no negócio casa a etiqueta posta só no contato", async () => {
    const fatos = await carregarFatosDaAutomacaoPg(pool({ tags: ["vip"] }, [{ id: NEGOCIO, tags: [] }]), ORG, CONTATO, {});
    expect(avaliarRegraNova({ kind: "tag", target: "lead", op: "has_any", tags: ["VIP"] }, fatos)).toBe(true);
  });
});

describe("comparações pela régua da etiqueta", () => {
  const fatos = (tags: string[]): FatosDaAutomacao =>
    ({
      contato: null,
      negocio: { id: NEGOCIO, title: "N", pipeline_id: "p", stage_id: "s", status: "open", value_cents: null, owner_user_id: null, source: "", tags, expected_close_date: null, custom_fields: {}, lost_reason: null },
      negocios: [],
      vars: {},
    }) as unknown as FatosDaAutomacao;

  it("condição com etiqueta de 41 a 60 letras casa a gravada (cortada em 40)", () => {
    const configurada = "Cliente indicado pelo programa de parceiros 2026";
    expect(configurada.length).toBeGreaterThan(40);
    const gravada = etiquetasEfetivas([], [configurada]);
    expect(avaliarRegraNova({ kind: "tag", target: "lead", op: "has_any", tags: [configurada] }, fatos(gravada))).toBe(true);
  });

  it("mesmaTag: 41 a 60 letras e caixa não contam", () => {
    const longa = "x".repeat(41) + "Y".repeat(19);
    expect(mesmaTag(longa, longa.slice(0, 40))).toBe(true);
    expect(mesmaTag(" Quente ", "quente")).toBe(true);
    expect(mesmaTag("pós-venda", "pos venda")).toBe(false);
  });

  it("gatilho de etiqueta adicionada com nome longo casa a etiqueta gravada", () => {
    const longa = "Etiqueta configurada com cinquenta e poucas letras!!";
    expect(
      casaGatilho(
        { kind: "tag_added", target: "lead", tags: [longa] } as never,
        { tipo: "tag_added", alvo: "lead", lead_id: NEGOCIO, contact_id: null, tags: [longa.toLowerCase().slice(0, 40)], causado_pela_automacao: false } as never,
        false,
      ),
    ).toBe(true);
  });

  it("follow-up: 'Quente' na regra casa 'quente' gravado", () => {
    const node: FlowNode = {
      id: "c1", type: "condition", label: "Check", position: { x: 0, y: 0 },
      config: { combinator: "and", checks: [{ field: "tag", op: "eq", value: "Quente" }] },
    } as FlowNode;
    const edges: FlowEdge[] = [
      { id: "y", source: "c1", target: "yes", priority: 0, condition: { type: "cond_result", value: true } },
      { id: "n", source: "c1", target: "no", priority: 0, condition: { type: "cond_result", value: false } },
    ];
    const lead: LeadFacts = { lead_stage: null, tags: ["quente"], steps_taken: 0, last_outcome: null };
    const enrollment = { id: "e", organization_id: ORG, current_node_id: "c1", steps_taken: 0, status: "active" } as unknown as EnrollmentRow;
    const now = new Date("2026-12-07T12:00:00Z");
    expect(processNode({ node, edges, enrollment, lead, clock: () => now })).toMatchObject({ next_node_id: "yes" });
    const neq = { ...node, config: { combinator: "and", checks: [{ field: "tag", op: "neq", value: "QUENTE" }] } } as FlowNode;
    expect(processNode({ node: neq, edges, enrollment, lead, clock: () => now })).toMatchObject({ next_node_id: "no" });
  });

  it("card: 'Meta_ads' do funil casa 'meta_ads' do negócio", () => {
    const lead = {
      id: NEGOCIO, title: "N", value_cents: null, currency: "BRL", tags: ["meta_ads"],
      stage_changed_at: "2026-12-01T12:00:00Z", created_at: "2026-12-01T12:00:00Z",
      owner_kind: "user", owner_user_id: null, owner_agent_id: null, next_action: null, score: null,
    } as unknown as Lead;
    const card = buildCardInput(lead, {
      stageName: "Novo",
      ownerNames: new Map(),
      canonicalTags: ["Meta_ads"],
      now: new Date("2026-12-07T12:00:00Z"),
    });
    expect(card.canonicalTag).toBe("Meta_ads");
  });
});

describe("quadro: o editor parte da coluna crua", () => {
  it("a resposta da escrita vira tags_do_negocio, e tags segue a soma com o contato", () => {
    const atual = { id: NEGOCIO, tags: ["vip", "quente"], tags_do_negocio: ["Quente"], contact_tags: ["vip"] } as unknown as Lead;
    const gravado = { id: NEGOCIO, tags: ["Quente", "Novo"] } as unknown as Lead;
    const r = mesclaNoQuadro(atual, gravado);
    expect(r.tags_do_negocio).toEqual(["Quente", "Novo"]);
    expect(r.tags).toEqual(["vip", "quente", "novo"]);
  });
});

describe("GET /api/v1/leads/{id}", () => {
  type Linha = Record<string, unknown>;
  function supabase(tabelas: Record<string, Linha[]>) {
    return {
      from(tabela: string) {
        const filtros: Array<(l: Linha) => boolean> = [];
        const linhas = () => (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
        const b = {
          select: () => b,
          eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), b),
          in: (c: string, vs: unknown[]) => (filtros.push((l) => vs.includes(l[c])), b),
          maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
          then: (ok: (r: { data: Linha[]; error: null }) => unknown) => Promise.resolve(ok({ data: linhas(), error: null })),
        };
        return b;
      },
    } as never;
  }
  const ctx = { organization_id: ORG, requestId: "r", actor: { type: "user", id: "u" } } as never;

  it("tags = soma do contato (mesma organização) e do negócio; a de outra organização nunca entra", async () => {
    const db = supabase({
      crm_leads: [{ id: NEGOCIO, organization_id: ORG, contact_id: CONTATO, tags: ["Quente"] }],
      contacts: [
        { id: CONTATO, organization_id: ORG, tags: ["vip"], is_personal: false },
        { id: CONTATO, organization_id: "outra", tags: ["vazou"], is_personal: false },
      ],
    });
    const lead = await getLeadHandler(db, ctx, NEGOCIO);
    expect(lead.tags).toEqual(["vip", "quente"]);
  });

  it("negócio sem contato: só as do negócio, normalizadas", async () => {
    const db = supabase({ crm_leads: [{ id: NEGOCIO, organization_id: ORG, contact_id: null, tags: [" VIP "] }], contacts: [] });
    const lead = await getLeadHandler(db, ctx, NEGOCIO);
    expect(lead.tags).toEqual(["vip"]);
  });
});
