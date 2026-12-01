/**
 * Armazenamento por empresa na rota de Uso da Plataforma.
 *
 * O dublê aplica o `in("organization_id", ...)` de verdade e o `rpc` devolve o
 * que a função SQL devolveria (uma linha por empresa; `organization_id: null`
 * = arquivos sem empresa). Falha da RPC ou dos limites nunca derruba a rota.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";

import { GET } from "./route";

vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/requirePlatformAdmin")>()),
  requirePlatformAdmin: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const MB = 1024 * 1024;
const ORG_A = "22222222-2222-4222-8222-222222222222";
const ORG_B = "33333333-3333-4333-8333-333333333333";

type Linha = Record<string, unknown>;

function dubleAdmin(
  tabelas: Record<string, Linha[]>,
  rpc: () => Promise<{ data: unknown; error: { message: string } | null }>,
  tabelasQueFalham: string[] = [],
) {
  function consulta(tabela: string, filtros: Array<(l: Linha) => boolean> = []) {
    const api: Record<string, unknown> = {
      select: () => consulta(tabela, filtros),
      in: (c: string, v: unknown[]) => consulta(tabela, [...filtros, (l) => v.includes(l[c])]),
      is: () => consulta(tabela, filtros),
      not: () => consulta(tabela, filtros),
      gte: () => consulta(tabela, filtros),
      eq: () => consulta(tabela, filtros),
      limit: () => consulta(tabela, filtros),
      order: () => consulta(tabela, filtros),
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        tabelasQueFalham.includes(tabela)
          ? Promise.reject(new Error("falha de leitura")).then(resolve, reject)
          : resolve({ data: (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l))), error: null }),
    };
    return api;
  }
  return { from: (t: string) => consulta(t), rpc };
}

const orgs = [
  { id: ORG_A, display_name: "Cliente A", slug: "a" },
  { id: ORG_B, display_name: "Cliente B", slug: "b" },
];

async function chamar() {
  const res = await GET(new NextRequest("http://localhost/api/v1/admin/usage?range=30d"));
  return { res, corpo: await res.json() };
}

const porOrg = (corpo: { data: { tenants: Array<{ organization_id: string }> } }, id: string) =>
  corpo.data.tenants.find((t) => t.organization_id === id) as unknown as Record<string, unknown>;

beforeEach(() => {
  vi.mocked(requirePlatformAdmin).mockReset();
  vi.mocked(requirePlatformAdmin).mockResolvedValue({ user: { id: "u" } } as never);
  vi.mocked(createAdminClient).mockReset();
  vi.mocked(logger.warn).mockClear();
});

describe("GET /api/v1/admin/usage — armazenamento por empresa", () => {
  it("mostra os MB de cada empresa e os arquivos sem empresa", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      dubleAdmin({ organizations: orgs }, async () => ({
        data: [
          { organization_id: ORG_A, bytes: 5 * MB },
          { organization_id: ORG_B, bytes: 1.5 * MB },
          { organization_id: null, bytes: 2 * MB },
        ],
        error: null,
      })) as never,
    );

    const { res, corpo } = await chamar();

    expect(res.status).toBe(200);
    expect(porOrg(corpo, ORG_A).armazenamento_mb).toBe(5);
    expect(porOrg(corpo, ORG_B).armazenamento_mb).toBe(1.5);
    expect(corpo.data.armazenamento_sem_empresa_mb).toBe(2);
  });

  it("com limite no plano, devolve o limite e a % usada", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      dubleAdmin(
        {
          organizations: orgs,
          billing_contracts: [
            { organization_id: ORG_A, billing_plans: { limits: { armazenamento_mb: 20 } } },
            { organization_id: ORG_B, billing_plans: { limits: { funis: 3 } } },
          ],
        },
        async () => ({
          data: [
            { organization_id: ORG_A, bytes: 5 * MB },
            { organization_id: ORG_B, bytes: 1 * MB },
          ],
          error: null,
        }),
      ) as never,
    );

    const { corpo } = await chamar();

    expect(porOrg(corpo, ORG_A)).toMatchObject({
      armazenamento_mb: 5,
      armazenamento_limite_mb: 20,
      armazenamento_pct: 25,
    });
  });

  it("sem limite no plano, mostra só o uso", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      dubleAdmin(
        {
          organizations: orgs,
          billing_contracts: [{ organization_id: ORG_B, billing_plans: { limits: { funis: 3 } } }],
        },
        async () => ({ data: [{ organization_id: ORG_B, bytes: 1 * MB }], error: null }),
      ) as never,
    );

    const { corpo } = await chamar();

    expect(porOrg(corpo, ORG_B)).toMatchObject({
      armazenamento_mb: 1,
      armazenamento_limite_mb: null,
      armazenamento_pct: null,
    });
    // empresa sem nenhum arquivo: 0 MB, e não "—"
    expect(porOrg(corpo, ORG_A).armazenamento_mb).toBe(0);
  });

  it("o ajuste da organização vence o limite do plano", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      dubleAdmin(
        {
          organizations: orgs,
          billing_contracts: [{ organization_id: ORG_A, billing_plans: { limits: { armazenamento_mb: 20 } } }],
          billing_plan_adjustments: [{ organization_id: ORG_A, limits: { armazenamento_mb: 10 } }],
        },
        async () => ({ data: [{ organization_id: ORG_A, bytes: 5 * MB }], error: null }),
      ) as never,
    );

    const { corpo } = await chamar();

    expect(porOrg(corpo, ORG_A)).toMatchObject({ armazenamento_limite_mb: 10, armazenamento_pct: 50 });
  });

  it("falha da RPC não derruba a rota: armazenamento vira null e há warn", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      dubleAdmin({ organizations: orgs }, async () => ({ data: null, error: { message: "boom" } })) as never,
    );

    const { res, corpo } = await chamar();

    expect(res.status).toBe(200);
    expect(corpo.data.tenants).toHaveLength(2);
    expect(porOrg(corpo, ORG_A).armazenamento_mb).toBeNull();
    expect(corpo.data.armazenamento_sem_empresa_mb).toBeNull();
    expect(logger.warn).toHaveBeenCalled();
  });

  it("RPC que lança (função ausente) também não derruba a rota", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      dubleAdmin({ organizations: orgs }, async () => {
        throw new Error("function does not exist");
      }) as never,
    );

    const { res, corpo } = await chamar();

    expect(res.status).toBe(200);
    expect(porOrg(corpo, ORG_A).armazenamento_mb).toBeNull();
  });

  it("falha na leitura dos limites mantém o uso e só tira o limite", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      dubleAdmin(
        { organizations: orgs },
        async () => ({ data: [{ organization_id: ORG_A, bytes: 3 * MB }], error: null }),
        ["billing_contracts"],
      ) as never,
    );

    const { res, corpo } = await chamar();

    expect(res.status).toBe(200);
    expect(porOrg(corpo, ORG_A)).toMatchObject({ armazenamento_mb: 3, armazenamento_limite_mb: null });
    expect(logger.warn).toHaveBeenCalled();
  });

  it("recusa quem não é administrador da instalação, sem tocar no banco", async () => {
    vi.mocked(requirePlatformAdmin).mockRejectedValue(new Error("nope"));

    const { res } = await chamar();

    expect(res.status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});
