/**
 * A action que grava a META DE RECEITA em R$ (Leva 2, A2/A8, migration 1029).
 *
 *   1. salvar grava `alvo_cents` + a moeda DA ORGANIZAÇÃO (nunca a do corpo), com
 *      `alvo` nulo — o par que a constraint da tabela exige;
 *   2. os dois campos juntos, ou nenhum, são recusados antes de qualquer leitura;
 *   3. regravar o mês atualiza e audita de quanto para quanto;
 *   4. atendente continua sem gravar.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";

let papel = "manager";
let existente: { id: string; alvo: number | null; alvo_cents: number | null } | null = null;
const inseridas: Array<Record<string, unknown>> = [];
const atualizadas: Array<Record<string, unknown>> = [];
const filtrosLidos: Array<[string, unknown]> = [];
const auditadas: Array<Record<string, unknown>> = [];

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (e: Record<string, unknown>) => {
    auditadas.push(e);
  }),
}));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaDaOrganizacao: vi.fn(async () => "USD") }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({
    id: USER,
    is_platform_admin: false,
    platform_admin_scope: null,
    support: null,
  })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: ORG, name: "Loja", role: papel })),
  mfaEmDivida: vi.fn(async () => false),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const c = {
        select: () => c,
        eq: (coluna: string, valor: unknown) => {
          filtrosLidos.push([coluna, valor]);
          return c;
        },
        is: () => c,
        maybeSingle: async () => ({ data: existente, error: null }),
        insert: async (linha: Record<string, unknown>) => {
          inseridas.push(linha);
          return { error: null };
        },
        update: (valores: Record<string, unknown>) => {
          atualizadas.push(valores);
          const u = { eq: () => u, then: (r: (v: { error: null }) => void) => r({ error: null }) };
          return u;
        },
      };
      return c;
    },
  }),
}));

const { definirMetaMensal } = await import("@/app/actions/settings/definirMetaMensal");

beforeEach(() => {
  papel = "manager";
  existente = null;
  inseridas.length = 0;
  atualizadas.length = 0;
  filtrosLidos.length = 0;
  auditadas.length = 0;
});

describe("definirMetaMensal — receita_ganha", () => {
  it("grava alvo_cents e a moeda da organização, sem a quantidade", async () => {
    const r = await definirMetaMensal({
      periodo: "2026-12",
      indicador: "receita_ganha",
      alvo_cents: 5_000_000,
    });
    expect(r).toEqual({ ok: true });
    expect(inseridas).toEqual([
      expect.objectContaining({
        organization_id: ORG,
        periodo: "2026-12-01",
        indicador: "receita_ganha",
        pipeline_id: null,
        alvo: null,
        alvo_cents: 5_000_000,
        currency: "USD",
      }),
    ]);
    expect(filtrosLidos).toContainEqual(["indicador", "receita_ganha"]);
    expect(auditadas).toEqual([
      expect.objectContaining({
        action: "crm_meta.created",
        metadata: expect.objectContaining({ alvo_cents: 5_000_000, currency: "USD" }),
      }),
    ]);
  });

  it("regravar o mês atualiza e audita o valor anterior", async () => {
    existente = { id: "meta-9", alvo: null, alvo_cents: 4_000_000 };
    await definirMetaMensal({ periodo: "2026-12", indicador: "receita_ganha", alvo_cents: 6_000_000 });
    expect(inseridas).toEqual([]);
    expect(atualizadas[0]).toEqual(
      expect.objectContaining({ alvo: null, alvo_cents: 6_000_000, currency: "USD" }),
    );
    expect(auditadas[0]?.action).toBe("crm_meta.updated");
    expect(auditadas[0]?.metadata).toEqual(
      expect.objectContaining({ alvo_cents: 6_000_000, alvo_anterior: 4_000_000 }),
    );
  });

  it("os dois campos juntos, ou nenhum, são recusados sem tocar no banco", async () => {
    const juntos = await definirMetaMensal({
      periodo: "2026-12",
      indicador: "receita_ganha",
      alvo: 10,
      alvo_cents: 100,
    });
    const nenhum = await definirMetaMensal({ periodo: "2026-12", indicador: "receita_ganha" });
    expect(juntos).toEqual(expect.objectContaining({ ok: false, error: "validation_failed" }));
    expect(nenhum).toEqual(expect.objectContaining({ ok: false, error: "validation_failed" }));
    expect(filtrosLidos).toEqual([]);
    expect(inseridas).toEqual([]);
  });

  it("atendente não grava a meta de receita", async () => {
    papel = "agent";
    const r = await definirMetaMensal({
      periodo: "2026-12",
      indicador: "receita_ganha",
      alvo_cents: 100,
    });
    expect(r).toEqual({ ok: false, error: "forbidden_role" });
    expect(inseridas).toEqual([]);
    expect(auditadas).toEqual([]);
  });
});
