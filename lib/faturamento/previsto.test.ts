import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { carregarPrevistoDaOrganizacao } from "@/lib/faturamento/previsto";

const ORG = "11111111-1111-4111-8111-111111111111";

interface Linha {
  id: string;
  pipeline_id?: string;
  stage_id: string;
  status: string;
  value_cents: number | null;
  currency: string | null;
  expected_close_date: string | null;
}

/** Dublê mínimo do PostgREST: registra os filtros e serve `range` de verdade. */
function banco(etapas: unknown[], leads: Linha[], funis: Array<{ id: string }> = [{ id: "f1" }]) {
  const eqs: Array<{ tabela: string; col: string; val: unknown }> = [];
  const faixas: Array<[number, number]> = [];
  const from = (tabela: string) => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.order = () => q;
    q.eq = (col: string, val: unknown) => {
      eqs.push({ tabela, col, val });
      return q;
    };
    q.range = (a: number, b: number) => {
      faixas.push([a, b]);
      return Promise.resolve({ data: leads.slice(a, b + 1), error: null });
    };
    q.then = (ok: (v: unknown) => unknown) =>
      Promise.resolve({ data: tabela === "crm_pipelines" ? funis : etapas, error: null }).then(ok);
    return q;
  };
  return { cliente: { from } as unknown as SupabaseClient, eqs, faixas };
}

const lead = (
  n: number,
  stage: string,
  valor: number | null,
  moeda: string | null = "BRL",
): Linha => ({
  id: `l${n}`,
  pipeline_id: "f1",
  stage_id: stage,
  status: "open",
  value_cents: valor,
  currency: moeda,
  expected_close_date: null,
});

describe("carregarPrevistoDaOrganizacao", () => {
  const etapas = [
    { id: "e50", name: "Proposta", is_won: false, is_lost: false, win_probability: 50 },
    { id: "e10", name: "Novo", is_won: false, is_lost: false, win_probability: 10 },
    { id: "esem", name: "Sem chance", is_won: false, is_lost: false, win_probability: null },
  ];

  it("soma valor × chance da etapa e leva a empresa da sessão em todas as consultas", async () => {
    const { cliente, eqs } = banco(etapas, [lead(1, "e50", 10000), lead(2, "e10", 20000)]);
    const r = await carregarPrevistoDaOrganizacao(cliente, ORG);
    // 10000 × 50% + 20000 × 10% = 5000 + 2000
    expect(r.totais).toEqual([{ moeda: "BRL", bruto_cents: 30000, ponderado_cents: 7000, n: 2 }]);
    expect(r.parcial).toBe(false);
    for (const tabela of ["crm_pipelines", "crm_stages", "crm_leads"]) {
      const daOrg = eqs.filter((e) => e.tabela === tabela && e.col === "organization_id");
      expect(daOrg.length).toBeGreaterThan(0);
      expect(daOrg.every((e) => e.val === ORG)).toBe(true);
    }
    expect(
      eqs.some((e) => e.tabela === "crm_leads" && e.col === "status" && e.val === "open"),
    ).toBe(true);
  });

  it("etapa sem probabilidade não pesa e não some: vai para sem_probabilidade", async () => {
    const { cliente } = banco(etapas, [lead(1, "esem", 8000), lead(2, "e50", 1000)]);
    const r = await carregarPrevistoDaOrganizacao(cliente, ORG);
    expect(r.totais[0]?.ponderado_cents).toBe(500);
    expect(r.sem_probabilidade).toEqual([
      { moeda: "BRL", bruto_cents: 8000, ponderado_cents: 0, n: 1 },
    ]);
  });

  it("moeda diferente não soma: um balde por moeda", async () => {
    const { cliente } = banco(etapas, [lead(1, "e50", 10000, "BRL"), lead(2, "e50", 10000, "EUR")]);
    const r = await carregarPrevistoDaOrganizacao(cliente, ORG);
    expect(r.totais.map((b) => [b.moeda, b.ponderado_cents])).toEqual([
      ["BRL", 5000],
      ["EUR", 5000],
    ]);
  });

  it("funil arquivado fica de fora: só funis vivos entram na soma", async () => {
    const doArquivado = { ...lead(9, "e50", 99999), pipeline_id: "f-arquivado" };
    const { cliente, eqs } = banco(etapas, [lead(1, "e50", 10000), doArquivado]);
    const r = await carregarPrevistoDaOrganizacao(cliente, ORG);
    expect(r.totais).toEqual([{ moeda: "BRL", bruto_cents: 10000, ponderado_cents: 5000, n: 1 }]);
    expect(
      eqs.some((e) => e.tabela === "crm_pipelines" && e.col === "is_archived" && e.val === false),
    ).toBe(true);
  });

  it("sem funil vivo o previsto é vazio", async () => {
    const { cliente } = banco(etapas, [lead(1, "e50", 10000)], []);
    expect((await carregarPrevistoDaOrganizacao(cliente, ORG)).totais).toEqual([]);
  });

  it("sem negócio aberto o previsto é vazio (a tela mostra zero)", async () => {
    const { cliente } = banco(etapas, []);
    const r = await carregarPrevistoDaOrganizacao(cliente, ORG);
    expect(r.totais).toEqual([]);
  });

  it("lê em páginas: mais de 1000 negócios não são cortados em silêncio", async () => {
    const muitos = Array.from({ length: 1500 }, (_, i) => lead(i, "e50", 100));
    const { cliente, faixas } = banco(etapas, muitos);
    const r = await carregarPrevistoDaOrganizacao(cliente, ORG);
    expect(r.totais[0]?.n).toBe(1500);
    expect(r.totais[0]?.ponderado_cents).toBe(1500 * 50);
    expect(faixas).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });
});
