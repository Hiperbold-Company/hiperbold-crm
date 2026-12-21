import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { createAdminClient } from "@/lib/supabase/admin";

import { GET } from "./route";

/**
 * GET /api/v1/admin/tenants — as colunas Plano e Conexões da lista de empresas
 * da plataforma (fase 2b, E12 e E13).
 *
 * O que estes testes guardam:
 *  - só super-admin: sem ele, 403 e o banco nem é aberto;
 *  - o plano e as conexões de TODA a página saem de DUAS consultas em lote, não
 *    de uma por empresa;
 *  - conexão = canal WORKING, não arquivado, e que não seja ligação (wacalls);
 *  - sem contrato é o plano Ilimitado (a regra de `planoDaOrganizacao`);
 *  - erro numa das leituras não derruba a lista: o campo some e a tela mostra "—".
 */

vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/requirePlatformAdmin")>()),
  requirePlatformAdmin: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const ADMIN = "11111111-1111-4111-8111-111111111111";
const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function org(id: string, slug: string) {
  return {
    id,
    slug,
    display_name: slug.toUpperCase(),
    legal_name: null,
    cnpj: null,
    status: "active",
    onboarded_at: "2026-01-01T00:00:00Z",
    suspended_at: null,
    suspended_kind: null,
    created_at: "2026-01-01T00:00:00Z",
    user_count: [{ count: 1 }],
    conversations_count: [{ count: 2 }],
  };
}

interface Resposta {
  data: unknown[] | null;
  error: { message: string } | null;
}

/** Builder encadeável que registra os filtros e resolve por tabela. */
function dubleAdmin(porTabela: Record<string, Resposta>) {
  const filtros: Record<string, Array<[string, unknown[]]>> = {};
  const consultas: string[] = [];
  const admin = {
    from(tabela: string) {
      consultas.push(tabela);
      filtros[tabela] = [];
      const b: Record<string, unknown> = {};
      for (const m of ["select", "order", "limit", "or", "in", "eq", "neq", "is", "gte", "range"]) {
        b[m] = (...args: unknown[]) => {
          filtros[tabela]!.push([m, args]);
          return b;
        };
      }
      b.then = (resolve: (v: Resposta) => unknown) =>
        Promise.resolve(porTabela[tabela] ?? { data: [], error: null }).then(resolve);
      return b;
    },
  };
  return { admin, filtros, consultas };
}

function chamar(consulta = "") {
  return GET(new NextRequest(`http://localhost/api/v1/admin/tenants${consulta}`));
}

interface Linha {
  id: string;
  plan_name?: string | null;
  connections_count?: number;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requirePlatformAdmin).mockResolvedValue({ user: { id: ADMIN } } as never);
});

describe("GET /api/v1/admin/tenants — a porta", () => {
  it("recusa quem não é platform admin (403) sem abrir o banco", async () => {
    vi.mocked(requirePlatformAdmin).mockRejectedValue(new Error("nope"));

    const res = await chamar();

    expect(res.status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/admin/tenants — Plano e Conexões", () => {
  it("traz o plano do contrato e a contagem de canais conectados de cada empresa", async () => {
    const { admin, filtros } = dubleAdmin({
      organizations: { data: [org(ORG_A, "a"), org(ORG_B, "b")], error: null },
      billing_contracts: {
        data: [{ organization_id: ORG_A, billing_plans: { name: "Pro" } }],
        error: null,
      },
      channel_sessions: {
        data: [{ organization_id: ORG_A }, { organization_id: ORG_A }, { organization_id: ORG_B }],
        error: null,
      },
    });
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await chamar();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Linha[] };
    const a = body.data.find((l) => l.id === ORG_A)!;
    const b = body.data.find((l) => l.id === ORG_B)!;

    expect(a).toMatchObject({ plan_name: "Pro", connections_count: 2 });
    // Sem contrato gravado: o Ilimitado, como `planoDaOrganizacao`.
    expect(b).toMatchObject({ plan_name: "Ilimitado", connections_count: 1 });

    // A régua de "conectado": WORKING, não arquivado, fora a ligação.
    const f = filtros.channel_sessions!;
    expect(f).toContainEqual(["eq", ["status", "WORKING"]]);
    expect(f).toContainEqual(["is", ["archived_at", null]]);
    expect(f).toContainEqual(["neq", ["provider", "wacalls"]]);
  });

  it("empresa sem canal tem 0 conexões, não campo ausente", async () => {
    const { admin } = dubleAdmin({
      organizations: { data: [org(ORG_A, "a")], error: null },
    });
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const body = (await (await chamar()).json()) as { data: Linha[] };

    expect(body.data[0]!.connections_count).toBe(0);
  });

  it("lê os canais por páginas (range) e soma todas, sem parar no teto de linhas", async () => {
    const pagina = (n: number) => Array.from({ length: n }, () => ({ organization_id: ORG_A }));
    const respostas = [pagina(1000), pagina(5)];
    const { admin, filtros } = dubleAdmin({
      organizations: { data: [org(ORG_A, "a")], error: null },
    });
    const from = admin.from;
    admin.from = (tabela: string) => {
      const b = from(tabela) as Record<string, unknown>;
      if (tabela === "channel_sessions") {
        b.then = (resolve: (v: Resposta) => unknown) =>
          Promise.resolve({ data: respostas.shift() ?? [], error: null }).then(resolve);
      }
      return b;
    };
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const body = (await (await chamar()).json()) as { data: Linha[] };

    expect(body.data[0]!.connections_count).toBe(1005);
    expect(filtros.channel_sessions).toContainEqual(["range", [1000, 1999]]);
  });

  it("uma consulta em lote por dado, filtrada pelos ids da página — nunca uma por empresa", async () => {
    const { admin, consultas, filtros } = dubleAdmin({
      organizations: { data: [org(ORG_A, "a"), org(ORG_B, "b")], error: null },
    });
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    await chamar();

    expect(consultas.filter((t) => t === "billing_contracts")).toHaveLength(1);
    expect(consultas.filter((t) => t === "channel_sessions")).toHaveLength(1);
    expect(filtros.billing_contracts).toContainEqual(["in", ["organization_id", [ORG_A, ORG_B]]]);
    expect(filtros.channel_sessions).toContainEqual(["in", ["organization_id", [ORG_A, ORG_B]]]);
  });

  it("erro ao ler contratos ou canais não derruba a lista: o campo fica sem valor", async () => {
    const { admin } = dubleAdmin({
      organizations: { data: [org(ORG_A, "a")], error: null },
      billing_contracts: { data: null, error: { message: "boom" } },
      channel_sessions: { data: null, error: { message: "boom" } },
    });
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await chamar();

    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Linha[] };
    expect(body.data[0]!.plan_name).toBeNull();
    expect(body.data[0]!.connections_count).toBeUndefined();
  });
});

describe("GET /api/v1/admin/tenants — ordem alfabética e cursor", () => {
  const ORG_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const nomeada = (id: string, nome: string) => ({ ...org(id, nome.toLowerCase()), display_name: nome });

  it("pede ao banco display_name asc e id asc (desempate)", async () => {
    const { admin, filtros } = dubleAdmin({ organizations: { data: [], error: null } });
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    await chamar();

    const ordens = filtros.organizations!.filter(([m]) => m === "order").map(([, a]) => a);
    expect(ordens).toEqual([
      ["display_name", { ascending: true }],
      ["id", { ascending: true }],
    ]);
  });

  it("a página cheia devolve um cursor (display_name, id) que a segunda página usa para continuar sem repetir nem pular", async () => {
    // Três empresas já em ordem; limit=2 → a 1ª página traz Alfa e Beta e sobra Zeta.
    const todas = [nomeada(ORG_A, "Alfa"), nomeada(ORG_B, "Beta, \"Ltda\" (x)"), nomeada(ORG_C, "Zeta")];
    const primeira = dubleAdmin({ organizations: { data: todas, error: null } });
    vi.mocked(createAdminClient).mockReturnValue(primeira.admin as never);

    const r1 = await chamar("?limit=2");
    const corpo1 = (await r1.json()) as { data: Linha[]; meta: { has_more: boolean; cursor: string } };
    expect(corpo1.data.map((l) => l.id)).toEqual([ORG_A, ORG_B]);
    expect(corpo1.meta.has_more).toBe(true);
    expect(JSON.parse(Buffer.from(corpo1.meta.cursor, "base64url").toString())).toEqual({
      display_name: 'Beta, "Ltda" (x)',
      id: ORG_B,
    });
    // limit + 1 para provar has_more.
    expect(primeira.filtros.organizations).toContainEqual(["limit", [3]]);

    const segunda = dubleAdmin({ organizations: { data: [todas[2]], error: null } });
    vi.mocked(createAdminClient).mockReturnValue(segunda.admin as never);
    const r2 = await chamar(`?limit=2&cursor=${corpo1.meta.cursor}`);
    const corpo2 = (await r2.json()) as { data: Linha[]; meta: { has_more: boolean; cursor: string | null } };

    expect(corpo2.data.map((l) => l.id)).toEqual([ORG_C]);
    expect(corpo2.meta.has_more).toBe(false);
    // Continua DEPOIS de (Beta..., id): nome maior, ou mesmo nome com id maior; nome entre aspas escapadas.
    expect(segunda.filtros.organizations).toContainEqual([
      "or",
      [
        `display_name.gt."Beta, \\"Ltda\\" (x)",and(display_name.eq."Beta, \\"Ltda\\" (x)",id.gt.${ORG_B})`,
      ],
    ]);
  });

  it("cursor inválido é ignorado (começa do início), como antes", async () => {
    const { admin, filtros } = dubleAdmin({ organizations: { data: [nomeada(ORG_A, "Alfa")], error: null } });
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await chamar("?cursor=nao-e-cursor");

    expect(res.status).toBe(200);
    expect(filtros.organizations!.some(([m]) => m === "or")).toBe(false);
  });
});

describe("GET /api/v1/admin/tenants — valores que entram no filtro (A-6)", () => {
  async function filtroOu(consulta: string): Promise<string[]> {
    const { admin, filtros } = dubleAdmin({ organizations: { data: [], error: null } });
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    expect((await chamar(consulta)).status).toBe(200);
    return filtros.organizations!.filter(([m]) => m === "or").map(([, a]) => String(a[0]));
  }

  it("busca com vírgula, parêntese e aspas vai entre aspas, sem virar outro filtro", async () => {
    const [ou] = await filtroOu(`?q=${encodeURIComponent('Beta, "Ltda" (x),id.not.is.null')}`);
    const termo = '"%Beta, \\"Ltda\\" (x),id.not.is.null%"';
    expect(ou).toBe(`display_name.ilike.${termo},slug::text.ilike.${termo},cnpj.ilike.${termo}`);
  });

  it("os curingas do ilike são texto literal: % e _ escapados, * vira um caractere qualquer", async () => {
    const [ou] = await filtroOu(`?q=${encodeURIComponent("100%_a*b")}`);
    expect(ou).toContain('display_name.ilike."%100\\\\%\\\\_a_b%"');
  });

  it("cursor cujo id não é uuid é ignorado", async () => {
    const forjado = Buffer.from(
      JSON.stringify({ display_name: "Alfa", id: `${ORG_A}),or(id.not.is.null` }),
    ).toString("base64url");
    expect(await filtroOu(`?cursor=${forjado}`)).toEqual([]);
  });
});

describe("GET /api/v1/admin/tenants — Assinatura", () => {
  const ORG_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const ORG_D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

  it("contrato ativo, suspenso, em avaliação e sem contrato (isenta)", async () => {
    const { admin, consultas } = dubleAdmin({
      organizations: { data: [org(ORG_A, "a"), org(ORG_B, "b"), org(ORG_C, "c"), org(ORG_D, "d")], error: null },
      billing_contracts: {
        data: [
          { organization_id: ORG_A, status: "ativa", billing_plans: { name: "Pro" } },
          { organization_id: ORG_B, status: "suspensa", billing_plans: { name: "Pro" } },
          { organization_id: ORG_C, status: "avaliacao", billing_plans: { name: "Start" } },
        ],
        error: null,
      },
    });
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const body = (await (await chamar()).json()) as {
      data: Array<{ id: string; assinatura_estado: string | null; assinatura_plano: string | null }>;
    };
    const por = (id: string) => body.data.find((l) => l.id === id)!;

    expect(por(ORG_A)).toMatchObject({ assinatura_estado: "ativa", assinatura_plano: "Pro" });
    expect(por(ORG_B)).toMatchObject({ assinatura_estado: "suspensa", assinatura_plano: "Pro" });
    expect(por(ORG_C)).toMatchObject({ assinatura_estado: "avaliacao", assinatura_plano: "Start" });
    expect(por(ORG_D)).toMatchObject({ assinatura_estado: "isenta", assinatura_plano: null });
    expect(consultas.filter((t) => t === "billing_contracts")).toHaveLength(1);
    expect(consultas).not.toContain("cobranca_assinaturas");
  });

  it("erro ao ler contratos não derruba a lista: estado null (a tela mostra traço)", async () => {
    const { admin } = dubleAdmin({
      organizations: { data: [org(ORG_A, "a")], error: null },
      billing_contracts: { data: null, error: { message: "boom" } },
    });
    vi.mocked(createAdminClient).mockReturnValue(admin as never);

    const res = await chamar();

    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Array<{ assinatura_estado: string | null }> };
    expect(body.data[0]!.assinatura_estado).toBeNull();
  });
});
