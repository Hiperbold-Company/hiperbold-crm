/**
 * META POR VENDEDOR NA ACTION (migration 1052, porte do repositório oficial).
 *
 *   1. a meta de um membro ativo agent+ grava `vendedor_id` e lê a linha pela
 *      chave do dono (nunca a da empresa);
 *   2. revogado, leitor ou id de fora da organização é recusado com o código
 *      próprio `vendedor_fora_da_equipe`, sem gravar nem auditar;
 *   3. meta por FUNIL é recusada (`validation_failed`), nunca ignorada;
 *   4. atendente e sessão de suporte não gravam meta de vendedor;
 *   5. a meta da empresa continua lendo `vendedor_id is null`.
 *
 * O falso é ciente da TABELA: `user_organizations` responde pela lista de
 * membros (com os filtros aplicados de verdade), `crm_metas` pela linha do mês.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
const USER = "11111111-1111-4111-8111-111111111111";
const VENDEDORA = "44444444-4444-4444-8444-444444444444";
const REVOGADO = "55555555-5555-4555-8555-555555555555";
const LEITOR = "66666666-6666-4666-8666-666666666666";
const DE_FORA = "77777777-7777-4777-8777-777777777777";

let papel = "manager";
let suporte: unknown = null;
let metaExistente: Record<string, unknown> | null = null;
const membros: Array<Record<string, unknown>> = [];
const inseridas: Array<Record<string, unknown>> = [];
const leiturasDeMeta: Array<Array<[string, string, unknown]>> = [];
const auditadas: Array<Record<string, unknown>> = [];

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (e: Record<string, unknown>) => {
    auditadas.push(e);
  }),
}));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({
    id: USER,
    is_platform_admin: false,
    platform_admin_scope: null,
    support: suporte,
  })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: ORG, name: "Loja", role: papel })),
  mfaEmDivida: vi.fn(async () => false),
}));

function leituraDeMembros() {
  const filtros: Array<(l: Record<string, unknown>) => boolean> = [];
  const c = {
    select: () => c,
    eq: (col: string, v: unknown) => {
      filtros.push((l) => l[col] === v);
      return c;
    },
    neq: (col: string, v: unknown) => {
      filtros.push((l) => l[col] !== v);
      return c;
    },
    is: (col: string, v: unknown) => {
      filtros.push((l) => (l[col] ?? null) === v);
      return c;
    },
    maybeSingle: async () => ({ data: membros.find((l) => filtros.every((f) => f(l))) ?? null, error: null }),
  };
  return c;
}

function leituraDeMeta() {
  const filtros: Array<[string, string, unknown]> = [];
  leiturasDeMeta.push(filtros);
  const c = {
    select: () => c,
    eq: (col: string, v: unknown) => {
      filtros.push(["eq", col, v]);
      return c;
    },
    is: (col: string, v: unknown) => {
      filtros.push(["is", col, v]);
      return c;
    },
    maybeSingle: async () => ({ data: metaExistente, error: null }),
    insert: async (linha: Record<string, unknown>) => {
      inseridas.push(linha);
      return { error: null };
    },
    update: () => {
      const u = { eq: () => u, then: (r: (v: { error: null }) => void) => r({ error: null }) };
      return u;
    },
  };
  return c;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (tabela: string) => (tabela === "user_organizations" ? leituraDeMembros() : leituraDeMeta()),
  }),
}));

vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaDaOrganizacao: async () => "BRL" }));

const { definirMetaMensal } = await import("@/app/actions/settings/definirMetaMensal");

beforeEach(() => {
  papel = "manager";
  suporte = null;
  metaExistente = null;
  inseridas.length = 0;
  leiturasDeMeta.length = 0;
  auditadas.length = 0;
  membros.length = 0;
  membros.push(
    { organization_id: ORG, user_id: VENDEDORA, role: "agent", revoked_at: null },
    { organization_id: ORG, user_id: REVOGADO, role: "agent", revoked_at: "2026-11-01T00:00:00Z" },
    { organization_id: ORG, user_id: LEITOR, role: "viewer", revoked_at: null },
    { organization_id: OUTRA_ORG, user_id: DE_FORA, role: "agent", revoked_at: null },
  );
});

describe("definirMetaMensal — meta do vendedor", () => {
  it("membro ativo agent+ recebe a meta: grava vendedor_id e lê pela chave dele", async () => {
    expect(
      await definirMetaMensal({ periodo: "2026-12", alvo: 12, vendedor_id: VENDEDORA }),
    ).toEqual({ ok: true });
    expect(inseridas).toEqual([
      expect.objectContaining({
        organization_id: ORG,
        periodo: "2026-12-01",
        indicador: "vendas_ganhas",
        pipeline_id: null,
        vendedor_id: VENDEDORA,
        alvo: 12,
      }),
    ]);
    expect(leiturasDeMeta.find((f) => f.length > 0)).toContainEqual(["eq", "vendedor_id", VENDEDORA]);
    expect(auditadas).toEqual([
      expect.objectContaining({
        action: "crm_meta.created",
        organizationId: ORG,
        metadata: expect.objectContaining({ vendedor_id: VENDEDORA }),
      }),
    ]);
  });

  it("meta de receita do vendedor grava alvo_cents na moeda da organização", async () => {
    expect(
      await definirMetaMensal({
        periodo: "2026-12",
        indicador: "receita_ganha",
        alvo_cents: 500_000,
        vendedor_id: VENDEDORA,
      }),
    ).toEqual({ ok: true });
    expect(inseridas[0]).toEqual(
      expect.objectContaining({ vendedor_id: VENDEDORA, alvo: null, alvo_cents: 500_000, currency: "BRL" }),
    );
  });

  it.each([
    ["revogado", REVOGADO],
    ["leitor", LEITOR],
    ["de outra organização", DE_FORA],
  ])("%s → vendedor_fora_da_equipe, sem gravar nem auditar", async (_nome, id) => {
    expect(await definirMetaMensal({ periodo: "2026-12", alvo: 12, vendedor_id: id })).toEqual({
      ok: false,
      error: "vendedor_fora_da_equipe",
    });
    expect(inseridas).toEqual([]);
    expect(auditadas).toEqual([]);
  });

  it("meta por funil é recusada, e não ignorada", async () => {
    const entrada = {
      periodo: "2026-12",
      alvo: 12,
      pipeline_id: "88888888-8888-4888-8888-888888888888",
    } as unknown as Parameters<typeof definirMetaMensal>[0];
    const r = await definirMetaMensal(entrada);
    expect(r).toEqual(expect.objectContaining({ ok: false, error: "validation_failed" }));
    expect(inseridas).toEqual([]);
    expect(leiturasDeMeta).toEqual([]);
  });

  it("atendente não grava meta de vendedor (nem a própria)", async () => {
    papel = "agent";
    expect(await definirMetaMensal({ periodo: "2026-12", alvo: 12, vendedor_id: USER })).toEqual({
      ok: false,
      error: "forbidden_role",
    });
    expect(inseridas).toEqual([]);
  });

  it("sessão de suporte só-leitura não grava", async () => {
    suporte = { status: "active", organization_id: ORG, access_mode: "support_readonly" };
    const r = await definirMetaMensal({ periodo: "2026-12", alvo: 12, vendedor_id: VENDEDORA });
    expect(r.ok).toBe(false);
    expect(inseridas).toEqual([]);
    expect(auditadas).toEqual([]);
  });

  it("a meta da empresa lê a linha com vendedor_id nulo (não a de um vendedor)", async () => {
    expect(await definirMetaMensal({ periodo: "2026-12", alvo: 30 })).toEqual({ ok: true });
    expect(leiturasDeMeta.find((f) => f.length > 0)).toContainEqual(["is", "vendedor_id", null]);
    expect(inseridas[0]).toEqual(expect.objectContaining({ vendedor_id: null, alvo: 30 }));
  });
});
