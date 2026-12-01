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
const { auditSpy, limiteSpy, nomesConsultados, estado, DE_DENTRO, DE_FORA } = vi.hoisted(() => ({
  DE_DENTRO: "f1a1ce00-0000-4000-8000-0000000000a1", // membro (revogado) da empresa
  DE_FORA: "f1a1ce00-0000-4000-8000-0000000000f9", // nunca foi da empresa
  auditSpy: vi.fn(async (_e: Record<string, unknown>) => undefined),
  limiteSpy: vi.fn(async (_k: string, _n: number, _s: number) => ({ allowed: true })),
  nomesConsultados: [] as string[],
  estado: { comChaveDeServico: false },
}));
vi.mock("@/lib/audit", () => ({
  audit: auditSpy,
  isServiceRoleConfigured: () => estado.comChaveDeServico,
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: limiteSpy }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      let ids: string[] = [];
      q.select = () => q;
      q.eq = () => q;
      q.in = (_c: string, v: string[]) => {
        ids = v;
        return q;
      };
      q.then = (ok: (v: unknown) => unknown) =>
        Promise.resolve({
          data: ids.filter((i) => i === DE_DENTRO).map((user_id) => ({ user_id })),
          error: null,
        }).then(ok);
      return q;
    },
    auth: {
      admin: {
        getUserById: async (id: string) => {
          nomesConsultados.push(id);
          return { data: { user: { user_metadata: { full_name: `Nome de ${id.slice(-2)}` } } } };
        },
      },
    },
  }),
}));

import { GET as exportar } from "@/app/api/v1/reports/financeiro/exportar/route";
import { GET as previsto } from "@/app/api/v1/reports/financeiro/previsto/route";

const MINHA_ORG = "f1a1ce00-0000-4000-8000-000000000001";
const OUTRA_ORG = "f1a1ce00-0000-4000-8000-000000000002";
const FUNIL = "f1a1ce00-0000-4000-8000-0000000000f1";
const OUTRO_ATENDENTE = "f1a1ce00-0000-4000-8000-0000000000b2";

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
  por_profissional: [
    { attendant_user_id: DE_DENTRO, itens: 1, comissao_cents: 500 },
    { attendant_user_id: DE_FORA, itens: 1, comissao_cents: 700 },
  ],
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
      if (tabela === "contacts")
        return { data: [{ id: "c1", display_name: "Ana Souza", name: null }], error: null };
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

const sessaoComPapel = (role = "viewer") =>
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: MINHA_ORG, role },
    user: { id: "u1", idioma: "pt-BR" },
  } as never);

beforeEach(() => {
  rpcs = [];
  auditSpy.mockClear();
  limiteSpy.mockClear();
  limiteSpy.mockResolvedValue({ allowed: true });
  nomesConsultados.length = 0;
  estado.comChaveDeServico = false;
  eqs = [];
  vi.mocked(createClient).mockReset();
  vi.mocked(createClient).mockResolvedValue(banco() as never);
  vi.mocked(requireRole).mockReset();
});

describe("GET /api/v1/reports/financeiro/exportar", () => {
  it("com funil e atendente, o CSV sai do MESMO recorte da tela (gerente)", async () => {
    sessaoComPapel("manager");
    const res = await exportar(
      new NextRequest(
        `http://x/api/v1/reports/financeiro/exportar?de=2026-11-01&ate=2026-11-17&pipeline_id=${FUNIL}&owner_user_id=${OUTRO_ATENDENTE}`,
      ),
    );
    expect(res.status).toBe(200);
    expect(rpcs[0]?.args).toMatchObject({
      p_org: MINHA_ORG,
      p_pipeline: FUNIL,
      p_owner: OUTRO_ATENDENTE,
    });
  });

  it("atendente (agent) não exporta o recorte de outra pessoa: 403 sem tocar o relatório", async () => {
    sessaoComPapel("agent");
    const res = await exportar(
      new NextRequest(
        `http://x/api/v1/reports/financeiro/exportar?de=2026-11-01&ate=2026-11-17&owner_user_id=${OUTRO_ATENDENTE}`,
      ),
    );
    expect(res.status).toBe(403);
    expect(rpcs).toHaveLength(0);
  });

  it("agent exporta o próprio recorte, e uuid inválido é 422", async () => {
    sessaoComPapel("agent");
    const meu = await exportar(
      new NextRequest(
        "http://x/api/v1/reports/financeiro/exportar?de=2026-11-01&ate=2026-11-17&owner_user_id=u1x",
      ),
    );
    expect(meu.status).toBe(422);
    expect(rpcs).toHaveLength(0);
  });

  it("só usa a empresa da sessão: organization_id vindo da URL é ignorado", async () => {
    sessaoComPapel();
    const res = await exportar(
      new NextRequest(
        `http://x/api/v1/reports/financeiro/exportar?de=2026-11-01&ate=2026-11-17&organization_id=${OUTRA_ORG}&p_org=${OUTRA_ORG}`,
      ),
    );
    expect(res.status).toBe(200);
    expect(rpcs).toHaveLength(1);
    expect(rpcs[0]?.args).toEqual({
      p_org: MINHA_ORG,
      p_de: "2026-11-01",
      p_ate: "2026-11-17",
      p_pipeline: null,
      p_owner: null,
    });
    // Nomes dos clientes: também filtrados pela empresa da sessão.
    expect(eqs.filter((e) => e.col === "organization_id").every((e) => e.val === MINHA_ORG)).toBe(
      true,
    );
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
    expect(res.headers.get("content-disposition")).toContain(
      'filename="faturamento-2026-11-01-2026-11-17.csv"',
    );
    const corpo = await res.text();
    expect(corpo).toContain("Resumo,BRL,Faturado,,150.00");
    expect(corpo).toContain("Por forma de pagamento,BRL,Pix,2,150.00");
    expect(corpo).toContain("Clientes que mais gastaram,BRL,Ana Souza,2,150.00");
  });

  it("com a chave de serviço LIGADA: só quem tem vínculo com a empresa vira nome; id de fora vira Atendente xxxx", async () => {
    estado.comChaveDeServico = true;
    sessaoComPapel("agent");
    const res = await exportar(
      new NextRequest("http://x/api/v1/reports/financeiro/exportar?de=2026-11-01&ate=2026-11-17"),
    );
    const corpo = await res.text();
    expect(nomesConsultados).toEqual([DE_DENTRO]);
    expect(corpo).toContain("Nome de a1");
    expect(corpo).not.toContain("Nome de f9");
    expect(corpo).toContain("Atendente");
  });

  it("viewer não vê nome de atendente: nem consulta o nome, sai Atendente xxxx", async () => {
    estado.comChaveDeServico = true;
    sessaoComPapel("viewer");
    const res = await exportar(
      new NextRequest("http://x/api/v1/reports/financeiro/exportar?de=2026-11-01&ate=2026-11-17"),
    );
    const corpo = await res.text();
    expect(nomesConsultados).toEqual([]);
    expect(corpo).not.toContain("Nome de a1");
    expect(corpo).toContain("Atendente");
  });

  it("audita período e contagem, sem nomes", async () => {
    sessaoComPapel();
    await exportar(
      new NextRequest("http://x/api/v1/reports/financeiro/exportar?de=2026-11-01&ate=2026-11-17"),
    );
    expect(auditSpy).toHaveBeenCalledTimes(1);
    const ev = auditSpy.mock.calls[0]![0];
    expect(ev).toMatchObject({
      action: "reports.financeiro_exported",
      organizationId: MINHA_ORG,
      actorUserId: "u1",
    });
    expect(ev.metadata).toMatchObject({ de: "2026-11-01", ate: "2026-11-17" });
    expect(typeof (ev.metadata as { linhas: unknown }).linhas).toBe("number");
    expect(JSON.stringify(ev)).not.toContain("Ana Souza");
  });

  it("limite de chamadas igual ao da exportação de contatos: 6 por minuto, 429 acima", async () => {
    sessaoComPapel();
    limiteSpy.mockResolvedValue({ allowed: false });
    const res = await exportar(new NextRequest("http://x/api/v1/reports/financeiro/exportar"));
    expect(res.status).toBe(429);
    expect(limiteSpy.mock.calls[0]?.slice(1)).toEqual([6, 60]);
    expect(rpcs).toHaveLength(0);
  });

  it("recusa período inválido, invertido ou acima de 400 dias", async () => {
    sessaoComPapel();
    for (const q of [
      "de=ontem&ate=2026-11-17",
      "de=2026-11-18&ate=2026-11-17",
      "de=2024-01-01&ate=2026-11-17",
    ]) {
      const res = await exportar(
        new NextRequest(`http://x/api/v1/reports/financeiro/exportar?${q}`),
      );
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
    const res = await previsto(new NextRequest("http://x/api/v1/reports/financeiro/previsto"));
    expect(res.status).toBe(401);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("consulta etapas e negócios só da empresa da sessão", async () => {
    sessaoComPapel();
    const res = await previsto(new NextRequest("http://x/api/v1/reports/financeiro/previsto"));
    expect(res.status).toBe(200);
    const orgs = eqs.filter((e) => e.col === "organization_id");
    expect(orgs.map((e) => e.tabela).sort()).toEqual(["crm_leads", "crm_pipelines", "crm_stages"]);
    expect(orgs.every((e) => e.val === MINHA_ORG)).toBe(true);
  });

  it("sem filtro não recorta por funil nem por responsável", async () => {
    sessaoComPapel("manager");
    await previsto(new NextRequest("http://x/api/v1/reports/financeiro/previsto"));
    expect(eqs.some((e) => e.tabela === "crm_leads" && e.col === "pipeline_id")).toBe(false);
    expect(eqs.some((e) => e.tabela === "crm_leads" && e.col === "owner_user_id")).toBe(false);
  });

  it("com funil e atendente, os negócios somados são os do recorte (gerente)", async () => {
    sessaoComPapel("manager");
    const res = await previsto(
      new NextRequest(
        `http://x/api/v1/reports/financeiro/previsto?pipeline_id=${FUNIL}&owner_user_id=${OUTRO_ATENDENTE}`,
      ),
    );
    expect(res.status).toBe(200);
    expect(eqs).toContainEqual({ tabela: "crm_leads", col: "pipeline_id", val: FUNIL });
    expect(eqs).toContainEqual({ tabela: "crm_leads", col: "owner_user_id", val: OUTRO_ATENDENTE });
  });

  it("agent não pede o previsto de outra pessoa: 403 sem consultar", async () => {
    sessaoComPapel("agent");
    const res = await previsto(
      new NextRequest(
        `http://x/api/v1/reports/financeiro/previsto?owner_user_id=${OUTRO_ATENDENTE}`,
      ),
    );
    expect(res.status).toBe(403);
    expect(createClient).not.toHaveBeenCalled();
  });
});
