/**
 * País e moeda escolhidos no onboarding NÃO são gravados numa empresa já configurada.
 *
 * Com o `_shared` REAL (`requireOnboardingCtx` e `patchOnboardingState`) e o dublê do client no
 * formato do PostgREST (filtro `.is("onboarded_at", null)` que não bate = zero linhas = `data: []`):
 *
 *  - `patchOnboardingState` com país e moeda numa empresa configurada lança `org_ja_configurada`
 *    e nada é gravado; numa empresa ainda no wizard, país e moeda vão no mesmo UPDATE;
 *  - as boas-vindas de uma aba antiga numa empresa configurada, trocando o país COM assinatura
 *    viva, vão para `/app/inbox` (#2146) — a guarda de empresa configurada roda ANTES da trava de
 *    país, então a pessoa não vê um aviso de país que não se aplica — e nada é gravado.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "11111111-1111-4111-8111-111111111111";

interface Linha {
  id: string;
  display_name: string;
  country: string | null;
  currency: string;
  onboarding_state: Record<string, unknown>;
  onboarded_at: string | null;
}

let linha: Linha;
let escritas: Record<string, unknown>[] = [];
let rpcs: string[] = [];

interface Consulta {
  table: string;
  op: "select" | "update";
  payload: Record<string, unknown> | null;
  filtros: Record<string, unknown>;
}
interface Resposta {
  data: unknown;
  error: { code?: string; message: string } | null;
}

const mundo = vi.hoisted(() => ({ membros: [] as unknown[], redirects: [] as string[] }));

vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    mundo.redirects.push(destino);
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => clienteFalso() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: () => {
    throw new Error("o submit não pode gravar em `organizations` pelo client de sessão");
  },
}));
vi.mock("@/lib/auth/server", () => ({
  mfaEmDivida: vi.fn(async () => false),
  loadAuthUser: vi.fn(async () => ({
    id: USER,
    email: "dono@qa.local",
    full_name: "Dona",
    organizations: mundo.membros,
    support: null,
  })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: ORG, name: "Org", role: "admin" })),
}));

import { acceptWelcome } from "@/app/actions/onboarding/acceptWelcome";
import { OnboardingError, patchOnboardingState } from "@/app/actions/onboarding/_shared";

function responder(c: Consulta): Resposta {
  if (c.table !== "organizations") throw new Error(`tabela não dublada no teste: ${c.table}`);
  if (c.op === "select") return { data: { ...linha }, error: null };
  const idBate = String(c.filtros.id ?? "") === linha.id;
  const onboardedBate =
    !("is:onboarded_at" in c.filtros) || (c.filtros["is:onboarded_at"] === null && linha.onboarded_at === null);
  if (!idBate || !onboardedBate) return { data: [], error: null };
  escritas.push({ ...(c.payload ?? {}) });
  linha = { ...linha, ...(c.payload as Partial<Linha>) };
  return { data: [{ id: linha.id }], error: null };
}

function clienteFalso() {
  const abrir = (table: string) => {
    const c: Consulta = { table, op: "select", payload: null, filtros: {} };
    const resolver = () => Promise.resolve(responder(c));
    const b = {
      select: () => b,
      update: (payload: Record<string, unknown>) => {
        c.op = "update";
        c.payload = payload;
        return b;
      },
      eq: (coluna: string, valor: unknown) => {
        c.filtros[coluna] = valor;
        return b;
      },
      is: (coluna: string, valor: unknown) => {
        c.filtros[`is:${coluna}`] = valor;
        return b;
      },
      limit: () => b,
      single: () => resolver(),
      maybeSingle: () => resolver(),
      then: (ok: (r: Resposta) => unknown, no?: (e: unknown) => unknown) => resolver().then(ok, no),
    };
    return b;
  };
  return {
    from: abrir,
    rpc: (nome: string) => {
      rpcs.push(nome);
      // Assinatura viva: se a trava fosse consultada, recusaria a troca.
      return Promise.resolve({ data: nome === "fn_billing_impedimento_de_troca_de_gateway" ? "assinatura_viva" : null, error: null });
    },
  } as never;
}

function montarBanco(onboardedAt: string | null) {
  linha = {
    id: ORG,
    display_name: "Nome Antigo",
    country: "BR",
    currency: "BRL",
    onboarding_state: { welcome: { accepted_at: "2026-01-01T00:00:00.000Z", timezone: "America/Sao_Paulo" } },
    onboarded_at: onboardedAt,
  };
  escritas = [];
  rpcs = [];
}

beforeEach(() => {
  vi.clearAllMocks();
  mundo.membros = [{ organization_id: ORG, organization_name: "Org", role: "admin", org_status: "active" }];
  mundo.redirects = [];
});

describe("país e moeda do onboarding numa empresa já configurada", () => {
  it("patchOnboardingState com país e moeda: lança org_ja_configurada e nada é gravado", async () => {
    montarBanco("2026-01-01T00:00:00.000Z");
    const erro = await patchOnboardingState(ORG, {}, { country: "US", currency: "USD" }, { soNoWizard: true }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(erro).toBeInstanceOf(OnboardingError);
    expect((erro as OnboardingError).code).toBe("org_ja_configurada");
    expect(escritas).toEqual([]);
    expect(linha).toMatchObject({ country: "BR", currency: "BRL" });
  });

  it("controle: empresa ainda no wizard grava país e moeda no mesmo UPDATE", async () => {
    montarBanco(null);
    await patchOnboardingState(ORG, {}, { country: "US", currency: "USD" }, { soNoWizard: true });
    expect(escritas).toHaveLength(1);
    expect(escritas[0]).toMatchObject({ country: "US", currency: "USD" });
  });

  it("boas-vindas de aba antiga trocando o país: vai para /app/inbox antes da trava, sem gravar nada", async () => {
    montarBanco("2026-01-01T00:00:00.000Z");
    const fd = new FormData();
    fd.set("display_name", "Clínica Nova");
    fd.set("timezone", "America/Sao_Paulo");
    fd.set("organization_id", ORG);
    fd.set("country", "US");

    const r = await acceptWelcome(fd).catch((err: unknown) => {
      if (err instanceof Error && err.message === "NEXT_REDIRECT") return "REDIRECT" as const;
      throw err;
    });

    expect(r).toBe("REDIRECT");
    expect(mundo.redirects).toEqual(["/app/inbox"]);
    expect(rpcs).not.toContain("fn_billing_impedimento_de_troca_de_gateway");
    expect(escritas).toEqual([]);
    expect(linha).toMatchObject({ country: "BR", currency: "BRL", display_name: "Nome Antigo" });
  });
});
