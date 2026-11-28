/**
 * As duas rotas novas do Faturamento (fase 1a): o CSV e o previsto.
 *
 * Roda os Route Handlers REAIS; só as fronteiras (sessão, cliente Supabase) são
 * dublês. O que se prova: a organização que vai ao banco é SEMPRE a da sessão —
 * pedir a de outra empresa pela URL não muda nada —, quem não tem papel é
 * recusado antes de qualquer consulta, e o CSV sai com os números do relatório.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ isServiceRoleConfigured: () => false }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { GET as exportar } from "@/app/api/v1/reports/financeiro/exportar/route";
import { GET as previsto } from "@/app/api/v1/reports/financeiro/previsto/route";

const MINHA_ORG = "f1a1ce00-0000-4000-8000-000000000001";
const OUTRA_ORG = "f1a1ce00-0000-4000-8000-000000000002";

const RELATORIO = {
  de: "2026-11-01",
  ate: "2026-11-17",
  entradas_cents: 15000,
  saidas_cents: 3000,
  saldo_cents: 12000,
  comandas_finalizadas: 2,
  comandas_estornadas: 0,
  faturado_cents: 15000,
  ticket_medio_cents: 7500,
  por_forma: [{ nome: "Pix", quantidade: 2, total_cents: 15000 }],
  por_profissional: [],
  por_servico: [],
  por_cliente: [{ contact_id: "c1", comandas: 2, total_cents: 15000 }],
};

let rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
let eqs: Array<{ tabela: string; col: string; val: unknown }>;

function banco() {
  const from = (tabela: string) => {
    const q: Record<string, unknown> = {};
    const resposta = () => {
      if (tabela === "organizations") return { data: { currency: "BRL" }, error: null };
      if (tabela === "contacts") return { data: [{ id: "c1", display_name: "Ana Souza", name: null }], error: null };
      return { data: [], error: null };
    };
    q.select = () => q;
    q.in = () => q;
    q.order = () => q;
    q.range = () => Promise.resolve(resposta());
    q.eq = (col: string, val: unknown) => {
      eqs.push({ tabela, col, val });
      return q;
    };
    q.maybeSingle = () => Promise.resolve(resposta());
    q.single = () => Promise.resolve(resposta());
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve(resposta()).then(ok);
    return q;
  };
  return {
    from,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      return { data: RELATORIO, error: null };
    },
  };
}

const sessaoComPapel = () =>
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: MINHA_ORG, role: "viewer" },
    user: { id: "u1", idioma: "pt-BR" },
  } as never);

beforeEach(() => {
  rpcs = [];
  eqs = [];
  vi.mocked(createClient).mockReset();
  vi.mocked(createClient).mockResolvedValue(banco() as never);
  vi.mocked(requireRole).mockReset();
});

describe("GET /api/v1/reports/financeiro/exportar", () => {
  it("só usa a empresa da sessão: organization_id vindo da URL é ignorado", async () => {
    sessaoComPapel();
    const res = await exportar(
      new NextRequest(
        `http://x/api/v1/reports/financeiro/exportar?de=2026-11-01&ate=2026-11-17&organization_id=${OUTRA_ORG}&p_org=${OUTRA_ORG}`,
      ),
    );
    expect(res.status).toBe(200);
    expect(rpcs).toHaveLength(1);
    expect(rpcs[0]?.args).toEqual({ p_org: MINHA_ORG, p_de: "2026-11-01", p_ate: "2026-11-17" });
    // Nomes dos clientes: também filtrados pela empresa da sessão.
    expect(eqs.filter((e) => e.col === "organization_id").every((e) => e.val === MINHA_ORG)).toBe(true);
    expect(JSON.stringify(rpcs)).not.toContain(OUTRA_ORG);
  });

  it("sem papel: recusa antes de consultar o banco", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 }),
    } as never);
    const res = await exportar(new NextRequest("http://x/api/v1/reports/financeiro/exportar"));
    expect(res.status).toBe(403);
    expect(rpcs).toHaveLength(0);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("devolve CSV para download, com os números do relatório e o nome do cliente", async () => {
    sessaoComPapel();
    const res = await exportar(
      new NextRequest("http://x/api/v1/reports/financeiro/exportar?de=2026-11-01&ate=2026-11-17"),
    );
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain('filename="faturamento-2026-11-01-2026-11-17.csv"');
    const corpo = await res.text();
    expect(corpo).toContain("Resumo,BRL,Faturado,,150.00");
    expect(corpo).toContain("Por forma de pagamento,BRL,Pix,2,150.00");
    expect(corpo).toContain("Clientes que mais gastaram,BRL,Ana Souza,2,150.00");
  });

  it("recusa período inválido, invertido ou acima de 400 dias", async () => {
    sessaoComPapel();
    for (const q of ["de=ontem&ate=2026-11-17", "de=2026-11-18&ate=2026-11-17", "de=2024-01-01&ate=2026-11-17"]) {
      const res = await exportar(new NextRequest(`http://x/api/v1/reports/financeiro/exportar?${q}`));
      expect(res.status).toBe(422);
    }
    expect(rpcs).toHaveLength(0);
  });
});

describe("GET /api/v1/reports/financeiro/previsto", () => {
  it("sem papel: recusa antes de consultar o banco", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: new Response("{}", { status: 401 }),
    } as never);
    const res = await previsto();
    expect(res.status).toBe(401);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("consulta etapas e negócios só da empresa da sessão", async () => {
    sessaoComPapel();
    const res = await previsto();
    expect(res.status).toBe(200);
    const orgs = eqs.filter((e) => e.col === "organization_id");
    expect(orgs.map((e) => e.tabela).sort()).toEqual(["crm_leads", "crm_stages"]);
    expect(orgs.every((e) => e.val === MINHA_ORG)).toBe(true);
  });
});
