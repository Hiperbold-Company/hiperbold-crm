/**
 * NEGÓCIO COM VENDAS REGISTRADAS (migration 1305): quem escreve e quem soma o valor.
 *
 * O banco mantém a soma por gatilho (provado em `tests/invariants/vendas-do-negocio.test.ts`). Aqui: as
 * portas do código não dizem que mudaram um valor que não mudou, e as contas não somam o mesmo dinheiro
 * como venda e como previsão, perda ou risco.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
  stageChangeReason: () => "movido",
}));
vi.mock("@/lib/leads/activity-write-failure", () => ({
  registraFalhaDeAtividade: vi.fn(async () => undefined),
}));
vi.mock("@/lib/atendimento/origem", () => ({ observeServiceOrigin: async () => "humano" }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ rpc: async () => ({ error: null }) }),
}));

import { updateLeadHandler } from "@/app/api/v1/leads/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { valorParaNegocioNovo } from "@/lib/leads/clonar-para-funil";
import { montarCompras, type LeadGanhoRow } from "@/lib/leads/compras-do-contato";
import { previsao } from "@/lib/leads/previsao";
import { agruparPerdas } from "@/lib/metrics/perdas";
import { separarValoresDoPeriodo } from "@/lib/metrics/valores-do-periodo";
import { gravarValorDaPropostaNoNegocio } from "@/lib/propostas/valor-do-negocio";
import { podeExcluirVenda, somaDasVendas, vendaDoNegocioCreateSchema } from "@/lib/schemas/lead-vendas";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LEAD = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

/** Um `crm_leads` de uma linha; o UPDATE respeita os filtros `.eq`. */
function bancoCom(negocio: Record<string, unknown>) {
  const linha: Record<string, unknown> = {
    id: LEAD, organization_id: ORG, contact_id: null, pipeline_id: "p", stage_id: "e", status: "open",
    title: "Negócio", description: null, value_cents: 10_000, currency: "BRL", expected_close_date: null,
    owner_user_id: null, owner_agent_id: null, owner_kind: null, tags: [], custom_fields: {},
    recurring_value_cents: null, recurring_period: null, recurring_months: null,
    updated_at: "2026-11-24T12:00:00.000Z", ...negocio,
  };
  const from = () => {
    const filtros: Array<[string, unknown]> = [];
    let valores: Record<string, unknown> | null = null;
    const executar = () => {
      const casa = filtros.every(([c, v]) => linha[c] === v);
      if (casa && valores) Object.assign(linha, valores);
      return casa ? { ...linha } : null;
    };
    const q = {
      select: () => q,
      update: (v: Record<string, unknown>) => ((valores = v), q),
      eq: (c: string, v: unknown) => (filtros.push([c, v]), q),
      maybeSingle: async () => ({ data: executar(), error: null }),
      then: (ok: (r: unknown) => unknown) => {
        const r = executar();
        return Promise.resolve(ok({ data: r ? [r] : [], error: null }));
      },
    };
    return q;
  };
  return { db: { from, rpc: async () => ({ error: null }) } as unknown as SupabaseClient, linha };
}

const ctx: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "user", id: "11111111-1111-4111-8111-111111111111" },
  requestId: "req",
  idioma: "pt-BR",
};

beforeEach(() => vi.clearAllMocks());

describe("quem escreve o valor", () => {
  it("editar o valor do negócio com vendas é recusado com aviso, e nada é gravado", async () => {
    const { db, linha } = bancoCom({ valor_pelas_vendas: true });
    await expect(
      updateLeadHandler(db as never, ctx, LEAD, { title: "Outro nome", value_cents: 5_000 }),
    ).rejects.toMatchObject({ status: 422, code: "valor_pelas_vendas", message: expect.stringContaining("soma das vendas") });
    expect(linha).toMatchObject({ title: "Negócio", value_cents: 10_000 });
  });

  it.each([
    ["ligada", { data: { settings: { crm: { registrar_venda: true } } }, error: null }, "registre ou exclua uma venda."],
    ["desligada", { data: { settings: {} }, error: null }, "Para mudá-lo, exclua uma venda."],
    ["ilegível", { data: null, error: { message: "falhou" } }, "Para mudá-lo, exclua uma venda."],
  ])("a recusa com a função %s não convida ao que a empresa não tem", async (_nome, resposta, fim) => {
    const { db } = bancoCom({ valor_pelas_vendas: true });
    const filtros: Array<[string, unknown]> = [];
    const orgs = {
      select: () => orgs,
      eq: (c: string, v: unknown) => (filtros.push([c, v]), orgs),
      maybeSingle: async () => resposta,
    };
    const from = vi.fn((tabela: string) => (tabela === "organizations" ? orgs : db.from(tabela)));
    await expect(
      updateLeadHandler({ ...db, from } as never, ctx, LEAD, { value_cents: 5_000 }),
    ).rejects.toMatchObject({ status: 422, message: expect.stringContaining(fim) });
    expect(filtros).toEqual([["id", ORG]]);
  });

  it("o formulário que reenvia o MESMO valor passa, e a automação pula só o valor", async () => {
    const { db, linha } = bancoCom({ valor_pelas_vendas: true });
    await updateLeadHandler(db as never, ctx, LEAD, { title: "Mesmo valor", value_cents: 10_000 });
    expect(linha.title).toBe("Mesmo valor");
    vi.mocked(emitLeadActivity).mockClear();
    await updateLeadHandler(db as never, ctx, LEAD, { title: "Outro nome", value_cents: 5_000 }, { pularValorComVendas: true });
    expect(linha).toMatchObject({ title: "Outro nome", value_cents: 10_000 });
    expect(emitLeadActivity).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(emitLeadActivity).mock.calls[0]![1])).not.toContain("value_cents");
  });

  it("trocar a moeda do negócio com vendas é recusado; a mesma moeda, ou o negócio sem vendas, passa", async () => {
    const { db, linha } = bancoCom({ valor_pelas_vendas: true, currency: "BRL" });
    await expect(
      updateLeadHandler(db as never, ctx, LEAD, { title: "Outro nome", currency: "USD" }),
    ).rejects.toMatchObject({ status: 422, code: "valor_pelas_vendas", message: expect.stringContaining("moeda") });
    expect(linha).toMatchObject({ title: "Negócio", currency: "BRL" });
    await updateLeadHandler(db as never, ctx, LEAD, { title: "Mesma moeda", currency: "BRL" });
    expect(linha.title).toBe("Mesma moeda");

    const sem = bancoCom({ valor_pelas_vendas: false, currency: "BRL" });
    await updateLeadHandler(sem.db as never, ctx, LEAD, { currency: "USD" });
    expect(sem.linha.currency).toBe("USD");
  });

  it("editar o negócio sem vendas grava o valor digitado", async () => {
    const { db, linha } = bancoCom({ valor_pelas_vendas: false });
    await updateLeadHandler(db as never, ctx, LEAD, { value_cents: 5_000 });
    expect(linha.value_cents).toBe(5_000);
  });

  it.each([
    [true, false, 10_000],
    [false, true, 5_000],
  ])("enviar proposta com vendas=%s: gravou=%s, valor=%s", async (comVendas, gravou, valor) => {
    const { db, linha } = bancoCom({ valor_pelas_vendas: comVendas });
    expect(
      await gravarValorDaPropostaNoNegocio(db, { organizationId: ORG, leadId: LEAD, totalCents: 5_000 }),
    ).toBe(gravou);
    expect(linha.value_cents).toBe(valor);
  });

  it("clonar ou retomar leva o que falta vender, nunca negativo", () => {
    expect(valorParaNegocioNovo({ value_cents: 300, valor_pelas_vendas: true, valor_digitado_cents: 1000 })).toBe(700);
    expect(valorParaNegocioNovo({ value_cents: 900, valor_pelas_vendas: true, valor_digitado_cents: 300 })).toBe(0);
    expect(valorParaNegocioNovo({ value_cents: 900, valor_pelas_vendas: true, valor_digitado_cents: null })).toBeNull();
    expect(valorParaNegocioNovo({ value_cents: 900, valor_pelas_vendas: false, valor_digitado_cents: null })).toBe(900);
  });
});

describe("quem soma o valor", () => {
  it("previsão: o que já foi vendido não é previsão", () => {
    const etapas = [{ id: "e", name: "E", is_won: false, is_lost: false, win_probability: 50 }];
    const negocio = {
      id: "1", stage_id: "e", status: "open" as const, value_cents: 1_000, currency: "BRL", expected_close_date: "2026-10-05",
    };
    const com = JSON.stringify(previsao([{ ...negocio, valor_pelas_vendas: true }], etapas, { fonte: "etapa" }));
    const sem = JSON.stringify(previsao([negocio], etapas, { fonte: "etapa" }));
    expect(sem).toContain("500");
    expect(com).not.toContain("500");
    expect(com).not.toContain("1000");
  });

  it("perdas: o negócio conta, o valor vendido não", () => {
    const perda = { lost_reason: "price", lost_from_stage_id: null, value_cents: 700, currency: "BRL" };
    const relatorio = JSON.stringify(agruparPerdas([perda, { ...perda, value_cents: 9_999, valor_pelas_vendas: true }], {}));
    expect(relatorio).toContain('"total":2');
    expect(relatorio).toContain('"valor_cents":700');
  });

  it("valores do período: a linha só da mensalidade soma recorrência e não conta outra venda", () => {
    const linha = { status: "won", closed_at: "2026-09-10T12:00:00.000Z", currency: "BRL", recurring_period: null };
    const v = separarValoresDoPeriodo({
      janela: { from: "2026-09-01T00:00:00.000Z", to: "2026-10-01T00:00:00.000Z" },
      negocios: [
        { ...linha, value_cents: 1_000, recurring_value_cents: null, conta_venda: true },
        { ...linha, value_cents: null, recurring_value_cents: 500, conta_venda: false },
      ],
    });
    expect(v.unico).toMatchObject({ centavos: 1_000, negocios: 1 });
    expect(v.recorrente_mensal.centavos).toBe(500);
  });

  it("últimas compras: a recompra vira duas compras do mesmo negócio", () => {
    const venda = (id: string, valor: number) =>
      ({
        id, lead_id: LEAD, venda_id: id, pipeline_id: "p", title: "Plano", status: "won", value_cents: valor,
        recurring_value_cents: null, recurring_period: null, recurring_months: null, currency: "BRL",
        closed_at: "2026-09-10T12:00:00Z", custom_fields: null, crm_pipelines: null,
      }) as unknown as LeadGanhoRow;
    const compras = JSON.parse(JSON.stringify(montarCompras([venda("v1", 100), venda("v2", 200)], []))) as unknown;
    const lista = (Array.isArray(compras) ? compras : Object.values(compras as object).find(Array.isArray)) as Array<{
      id: string; lead_id: string;
    }>;
    expect(lista.map((c) => [c.id, c.lead_id])).toEqual([["v1", LEAD], ["v2", LEAD]]);
  });
});

describe("a régua da venda", () => {
  it("a data vai até hoje, no dia da empresa; a observação vazia vira nula", () => {
    const schema = vendaDoNegocioCreateSchema("2026-12-21");
    expect(schema.parse({ valor_cents: 1, data: "2026-12-21", observacao: "  " }).observacao).toBeNull();
    expect(schema.safeParse({ valor_cents: 1, data: "2026-12-22" }).success).toBe(false);
    expect(schema.safeParse({ valor_cents: 1, data: "1999-12-31" }).success).toBe(false);
  });

  it("exclui quem registrou ou o gerente; sem autor conhecido, só o gerente", () => {
    expect(podeExcluirVenda({ created_by: "eu" }, "eu", false)).toBe(true);
    expect(podeExcluirVenda({ created_by: "outro" }, "eu", false)).toBe(false);
    expect(podeExcluirVenda({ created_by: null }, "eu", false)).toBe(false);
    expect(podeExcluirVenda({ created_by: null }, "eu", true)).toBe(true);
    expect(podeExcluirVenda({ created_by: "eu", do_fechamento: true }, "eu", true)).toBe(false);
    expect(somaDasVendas([{ valor_cents: 1 }, { valor_cents: 2 }])).toBe(3);
  });
});
