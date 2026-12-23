/**
 * AS LEITURAS DE GANHO COM VENDAS REGISTRADAS (migration 1306).
 *
 * `crm_ganhos` é a view (provada no Postgres em `tests/invariants/vendas-do-negocio.test.ts`). Aqui: as
 * rotas a leem com a organização da sessão, não contam a linha só da mensalidade como venda, e mostram
 * cada venda com o valor e o dia DELA, ligada ao negócio certo.
 */
import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/metrics/nomes", () => ({ nomesDasPessoas: vi.fn(async () => new Map()) }));

import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

const ORG = "22222222-2222-4222-8222-222222222222";
const VIZINHA = "33333333-3333-4333-8333-333333333333";
const NEGOCIO = "44444444-4444-4444-8444-444444444444";
const CONTATO = "55555555-5555-4555-8555-555555555555";
/** Dona da venda v1; o negócio já não é dela. */
const ANA = "55555555-5555-4555-8555-555555555551";
type Linha = Record<string, unknown>;

/** Banco em memória que APLICA filtros, ordem, faixa e contagem. */
function banco(tabelas: Record<string, Linha[]>) {
  return {
    auth: { getUser: async () => ({ data: { user: { id: "eu" } }, error: null }) },
    rpc: async () => ({ data: [], error: null }),
    from(tabela: string) {
      let linhas = [...(tabelas[tabela] ?? [])];
      let faixa: [number, number] = [0, 999];
      const filtra = (f: (l: Linha) => boolean) => ((linhas = linhas.filter(f)), q);
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => filtra((l) => l[c] === v),
        neq: (c: string, v: unknown) => filtra((l) => l[c] !== v),
        in: (c: string, v: unknown[]) => filtra((l) => v.includes(l[c])),
        gte: (c: string, v: string) => filtra((l) => l[c] != null && String(l[c]) >= v),
        lt: (c: string, v: string) => filtra((l) => l[c] != null && String(l[c]) < v),
        not: (c: string) => filtra((l) => l[c] != null),
        is: () => q,
        order: () => q,
        limit: (n: number) => ((faixa = [0, n - 1]), q),
        range: (a: number, b: number) => ((faixa = [a, b]), q),
        maybeSingle: async () => ({ data: linhas[0] ?? null, error: null }),
        then: (sim: (r: unknown) => unknown) =>
          Promise.resolve({ data: linhas.slice(faixa[0], faixa[1] + 1), count: linhas.length, error: null }).then(sim),
      };
      return q;
    },
  };
}

const ganho = (id: string, extra: Linha = {}): Linha => ({
  id, lead_id: NEGOCIO, venda_id: id, organization_id: ORG, contact_id: CONTATO, status: "won", conta_venda: true,
  title: "Plano", pipeline_id: "f", owner_user_id: null, currency: "BRL", value_cents: 1_000,
  recurring_value_cents: null, recurring_period: null, recurring_months: null,
  closed_at: "2026-09-10T15:00:00.000Z", tags_efetivas: [], ...extra,
});

beforeEach(() => {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "eu", idioma: "pt-BR", organizations: [] },
    org: { orgId: ORG, role: "manager", timezone: "America/Sao_Paulo" },
  } as never);
  vi.mocked(createClient).mockResolvedValue(
    banco({
      contacts: [{ id: CONTATO, organization_id: ORG }],
      organizations: [{ id: ORG, interface_settings: { compras_campos: [] } }],
      crm_leads: [
        {
          id: NEGOCIO, organization_id: ORG, title: "Plano", status: "open", value_cents: 3_000, valor_pelas_vendas: true,
          currency: "BRL", tags: [], created_at: "2026-09-01T12:00:00.000Z", closed_at: null, stage_changed_at: null,
          owner_user_id: null, pipeline_id: "f", stage_id: "e", contato: null, etapa: { name: "Negociação" },
          custom_fields: {}, crm_pipelines: { settings: {} },
        },
      ],
      crm_ganhos: [
        ganho("v1", { owner_user_id: ANA }),
        ganho("v2", { value_cents: 2_000, closed_at: "2026-09-20T15:00:00.000Z" }),
        ganho("mensalidade", { conta_venda: false, venda_id: null, value_cents: null, recurring_value_cents: 500 }),
        ganho("de-fora", { organization_id: VIZINHA, value_cents: 99_999 }),
        ganho("de-agosto", { closed_at: "2026-08-10T15:00:00.000Z" }),
      ],
      crm_metas: [
        {
          id: "m", organization_id: ORG, periodo: "2026-09-01", indicador: "leads_ganhos", pipeline_id: null,
          vendedor_id: null, alvo: 4, alvo_cents: null,
        },
      ],
    }) as never,
  );
});

const JANELA = "from=2026-09-01T00:00:00.000Z&to=2026-10-01T00:00:00.000Z";
const ler = async (rota: Promise<Response>) => {
  const res = await rota;
  expect(res.status).toBe(200);
  return (await res.json()).data;
};

describe("as rotas com vendas registradas", () => {
  it("lista de ganhos de Desempenho: uma linha por venda, com o valor e o id dela, do mesmo negócio", async () => {
    const { GET } = await import("@/app/api/v1/metrics/negocios/lista/route");
    const data = await ler(GET(new NextRequest(`http://localhost/x?${JANELA}&tipo=ganhos`)));
    expect(data.total).toBe(2);
    expect(data.negocios.map((n: Linha) => [n.id, n.venda_id, n.value_cents])).toEqual([
      [NEGOCIO, "v1", 1_000],
      [NEGOCIO, "v2", 2_000],
    ]);
  });

  it("lista de ganhos por atendente: vale o dono da VENDA, mesmo com o negócio já em outras mãos", async () => {
    const { GET } = await import("@/app/api/v1/metrics/negocios/lista/route");
    const data = await ler(GET(new NextRequest(`http://localhost/x?${JANELA}&tipo=ganhos&owner_user_id=${ANA}`)));
    expect(data.negocios.map((n: Linha) => [n.venda_id, n.owner_user_id])).toEqual([["v1", ANA]]);
  });

  it("lista de em aberto: o negócio aparece sem o valor que já entrou como venda", async () => {
    const { GET } = await import("@/app/api/v1/metrics/negocios/lista/route");
    const data = await ler(GET(new NextRequest(`http://localhost/x?${JANELA}&tipo=em_aberto`)));
    expect(data.negocios.map((n: Linha) => [n.id, n.value_cents])).toEqual([[NEGOCIO, null]]);
  });

  it("série temporal: conta as vendas, não a linha da mensalidade", async () => {
    const { GET } = await import("@/app/api/v1/metrics/serie/route");
    const data = await ler(GET(new NextRequest(`http://localhost/x?${JANELA}&granularidade=mes`)));
    expect(data.total).toBe(2);
  });

  it("últimas compras do contato: as vendas do negócio aberto, com o dia de cada uma", async () => {
    const { GET } = await import("@/app/api/v1/contacts/[id]/compras/route");
    const { compras } = await ler(GET(new NextRequest("http://localhost/x"), { params: Promise.resolve({ id: CONTATO }) }));
    expect(compras.map((c: Linha) => [c.lead_id, c.venda_id, c.value_cents])).toEqual([
      [NEGOCIO, "v2", 2_000],
      [NEGOCIO, "v1", 1_000],
      [NEGOCIO, "de-agosto", 1_000],
    ]);
  });

  // O seletor de produtos da conversa só não oferece "atualizar o valor" se souber que ele vem das vendas.
  it("painel do contato na conversa: o negócio vem com valor_pelas_vendas", () => {
    const rota = readFileSync("app/api/v1/contacts/[id]/crm-summary/route.ts", "utf8");
    expect(/const LEAD_COLS =\s*"([^"]+)"/.exec(rota)?.[1]?.split(", ")).toContain("valor_pelas_vendas");
  });
});
