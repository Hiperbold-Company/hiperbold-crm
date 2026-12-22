/**
 * LEVA 2 (B12) — Casos da IA: o caso grava o negócio e a lista mostra "% que viraram venda".
 *
 * Qual negócio o banco escolhe (aberto mais recente, mesma org) é provado com Postgres real em
 * `tests/invariants/caso-liga-o-negocio.test.ts`; aqui prendemos o CONTRATO do SQL, a falha que
 * não derruba o caso, o KPI da rota e a tela.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openCase } from "@/lib/agent-engine/agent/human-cases";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/app/ai/cases",
  useSearchParams: () => new URLSearchParams(""),
}));
const useCasesMock = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/ai/useCases", async () => {
  const actual = await vi.importActual<typeof import("@/hooks/ai/useCases")>("@/hooks/ai/useCases");
  return { ...actual, useCases: (...a: unknown[]) => useCasesMock(...a) };
});
vi.mock("@/app/app/ai/cases/_components/CaseDetail", () => ({ CaseDetail: () => null }));

import { CaseList } from "@/app/app/ai/cases/_components/CaseList";

const ORG = "22222222-2222-4222-8222-222222222222";
const CONVERSA = "33333333-3333-4333-8333-333333333333";
const CASO = "44444444-4444-4444-8444-444444444444";
const entrada = { title: "t", summary: "s", blocker: "b" };

afterEach(cleanup);

/** O caso abre numa transação: o mesmo dublê serve de pool e de conexão. */
const comConexao = <T extends object>(cliente: T) =>
  ({ ...cliente, connect: async () => ({ ...cliente, release: () => undefined }) }) as never;

describe("openCase — liga o negócio aberto mais recente do contato", () => {
  function pool(falhaNaLeituraDoNegocio = false) {
    const consultas: Array<{ sql: string; params: unknown[] }> = [];
    return {
      consultas,
      pool: comConexao({
        query: (sql: string, params: unknown[]) => {
          consultas.push({ sql, params });
          if (/update agent_cases/.test(sql) && falhaNaLeituraDoNegocio) return Promise.reject(new Error("banco fora"));
          return Promise.resolve({ rows: [{ case_id: CASO }], rowCount: 1 });
        },
      }),
    };
  }

  it("grava lead_id pelo contato da conversa, só negócio aberto, o mais recente, filtrado pela organização", async () => {
    const { pool: p, consultas } = pool();
    const r = await openCase(p, { tenantId: ORG, conversationId: CONVERSA }, entrada);
    expect(r).toEqual({ ok: true, caseId: CASO });
    const upd = consultas.find((c) => /update agent_cases/.test(c.sql))!;
    expect(upd.sql).toMatch(/set lead_id/);
    expect(upd.sql).toMatch(/l\.status = 'open'/);
    expect(upd.sql).toMatch(/order by l\.created_at desc\s+limit 1/);
    // a organização filtra a conversa, o negócio (via join) e o caso
    expect(upd.sql).toMatch(/c\.organization_id = \$1/);
    expect(upd.sql).toMatch(/l\.organization_id = c\.organization_id/);
    expect(upd.sql).toMatch(/where id = \$2 and organization_id = \$1/);
    expect(upd.params).toEqual([ORG, CASO, CONVERSA]);
  });

  it("falha na leitura do negócio não impede o caso: segue ok", async () => {
    const { pool: p } = pool(true);
    const r = await openCase(p, { tenantId: ORG, conversationId: CONVERSA }, entrada);
    expect(r).toEqual({ ok: true, caseId: CASO });
  });

  it("caso recusado (já havia aberto) não tenta ligar negócio", async () => {
    const consultas: string[] = [];
    const p = comConexao({
      query: (sql: string) => {
        consultas.push(sql);
        return Promise.resolve({ rows: [], rowCount: 0 });
      },
    });
    const r = await openCase(p, { tenantId: ORG, conversationId: CONVERSA }, entrada);
    expect(r.ok).toBe(false);
    expect(consultas.some((s) => /update agent_cases/.test(s))).toBe(false);
  });
});

describe("GET /api/v1/ai/cases — % que viraram venda", () => {
  type Linha = Record<string, unknown>;
  type Caso = { id: string; opened_at: string; lead_status: string | null; organization_id?: string };

  /** Dublê que HONRA eq/in/gte/not e o filtro embutido `crm_leads.status`. */
  function admin(casos: Caso[], falharNoKpi = false) {
    function consulta() {
      const filtros: Array<(c: Caso) => boolean> = [];
      let head = false;
      let inner = false;
      const c: Record<string, unknown> = {
        select: (cols: string, opts?: { head?: boolean }) => {
          head = !!opts?.head;
          inner = /crm_leads!inner/.test(cols);
          return c;
        },
        eq: (col: string, v: unknown) => {
          if (col === "crm_leads.status") filtros.push((l) => l.lead_status === v);
          else if (col === "organization_id") filtros.push((l) => (l.organization_id ?? ORG) === v);
          return c;
        },
        in: (col: string, v: unknown[]) => {
          if (col === "conversation_id") filtros.push((l) => v.includes(`conv-${l.id}`));
          return c;
        },
        gte: (_col: string, v: string) => (filtros.push((l) => l.opened_at >= v), c),
        not: () => (filtros.push((l) => l.lead_status !== null), c),
        order: () => c,
        limit: () => c,
        then: (ok: (v: unknown) => unknown) => {
          if (inner && falharNoKpi) return Promise.resolve({ count: null, data: null, error: { message: "boom" } }).then(ok);
          const achadas = casos.filter((l) => filtros.every((f) => f(l)));
          const linhas: Linha[] = achadas.map((l) => ({
            id: l.id,
            organization_id: l.organization_id ?? ORG,
            title: l.id,
            summary: "s",
            blocker: "b",
            kind: "outro",
            status: "resolved",
            opened_at: l.opened_at,
            closed_at: l.opened_at,
            conversation_id: `conv-${l.id}`,
            conversations: { contacts: { name: "Fulano", phone_number: "+55" } },
          }));
          return Promise.resolve(head ? { count: achadas.length, data: null, error: null } : { data: linhas, error: null }).then(ok);
        },
      };
      return c;
    }
    return { from: () => consulta() };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T15:00:00Z"));
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: "u", idioma: "pt-BR" },
      org: { orgId: ORG, name: "Org", role: "agent", timezone: "America/Sao_Paulo" },
    } as unknown as Awaited<ReturnType<typeof requireRole>>);
  });
  afterEach(() => vi.useRealTimers());

  async function chamar(casos: Caso[], falharNoKpi = false) {
    vi.mocked(createAdminClient).mockReturnValue(admin(casos, falharNoKpi) as unknown as ReturnType<typeof createAdminClient>);
    vi.mocked(createClient).mockResolvedValue({
      from: (tabela: string) => {
        const c: Record<string, unknown> = {};
        for (const m of ["select", "eq", "in"]) c[m] = () => c;
        c.then = (ok: (v: unknown) => unknown) =>
          Promise.resolve({
            data: tabela === "conversations" ? casos.map((x) => ({ id: `conv-${x.id}` })) : casos.map((x) => ({ conversation_id: `conv-${x.id}` })),
            error: null,
          }).then(ok);
        return c;
      },
    } as unknown as Awaited<ReturnType<typeof createClient>>);
    const { GET } = await import("@/app/api/v1/ai/cases/route");
    const res = await GET(new NextRequest("http://localhost/api/v1/ai/cases?status=resolved"));
    return (await res.json()) as {
      data: { cases: unknown[]; cases_with_deal_this_month: number | null; cases_won_this_month: number | null };
    };
  }

  const mes = "2026-12-05T10:00:00Z";

  it("4 casos com negócio, 1 ganho: 4 com negócio e 1 ganho (25%)", async () => {
    const { data } = await chamar([
      { id: "a", opened_at: mes, lead_status: "won" },
      { id: "b", opened_at: mes, lead_status: "open" },
      { id: "c", opened_at: mes, lead_status: "lost" },
      { id: "d", opened_at: mes, lead_status: "open" },
      // sem negócio, e de mês anterior: ficam fora da base
      { id: "e", opened_at: mes, lead_status: null },
      { id: "f", opened_at: "2026-11-10T10:00:00Z", lead_status: "won" },
    ]);
    expect(data.cases_with_deal_this_month).toBe(4);
    expect(data.cases_won_this_month).toBe(1);
  });

  it("sem casos com negócio: base zero", async () => {
    const { data } = await chamar([{ id: "a", opened_at: mes, lead_status: null }]);
    expect(data.cases_with_deal_this_month).toBe(0);
    expect(data.cases_won_this_month).toBe(0);
  });

  it("falha na contagem do KPI vira null e a lista segue", async () => {
    const { data } = await chamar([{ id: "a", opened_at: mes, lead_status: "won" }], true);
    expect(data.cases_with_deal_this_month).toBeNull();
    expect(data.cases_won_this_month).toBeNull();
    expect(data.cases).toHaveLength(1);
  });
});

describe("CaseList — KPI % que viraram venda", () => {
  function montar(data: unknown) {
    useCasesMock.mockReturnValue({ isLoading: false, data });
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <ProvedorDoRedesign ligado>
          <CaseList />
        </ProvedorDoRedesign>
      </QueryClientProvider>,
    );
  }

  it("1 de 4 = 25%, com o texto de apoio", () => {
    montar({ open_count: 0, cases_this_month: 4, cases_with_deal_this_month: 4, cases_won_this_month: 1, cases: [] });
    expect(screen.getByText("% que viraram venda")).toBeTruthy();
    expect(screen.getByText("25%")).toBeTruthy();
    expect(screen.getByText("Vale para os casos do mês com negócio ligado.")).toBeTruthy();
  });

  it("nenhum caso do mês com negócio: mostra —", () => {
    montar({ open_count: 0, cases_this_month: 3, cases_with_deal_this_month: 0, cases_won_this_month: 0, cases: [] });
    expect(screen.getByText("% que viraram venda")).toBeTruthy();
    expect(screen.getByText("—")).toBeTruthy();
  });

  it("falha do KPI (null): o item some e o resto da tela segue", () => {
    montar({ open_count: 2, cases_this_month: 3, cases_with_deal_this_month: null, cases_won_this_month: null, cases: [] });
    expect(screen.queryByText("% que viraram venda")).toBeNull();
    expect(screen.getByText("Casos no mês")).toBeTruthy();
  });
});
