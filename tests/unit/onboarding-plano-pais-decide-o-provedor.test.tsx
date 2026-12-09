/**
 * O PAÍS NO PASSO DE PAGAMENTO DO ONBOARDING DECIDE QUEM COBRA.
 *
 * Na instalação em que o cliente paga antes de configurar, as boas-vindas não aparecem; o país vem
 * no passo "Plano", antes da escolha. Trocar grava país e moeda (`escolherPaisDoOnboarding`, com a
 * MESMA regra das boas-vindas) e a página, montada de novo, mostra os planos no provedor certo:
 * Stripe (dólar) para os Estados Unidos, Asaas (real) para o resto. Com assinatura viva a troca é
 * recusada e nada muda.
 *
 * Código real: a action, `requireOnboardingCtx`/`patchOnboardingState`, a decisão de país, a trava,
 * `provedorDaOrganizacao` e a página. Dublê só nas bordas: sessão, banco no formato do PostgREST e
 * os componentes de cliente (trocados por marcadores).
 */
import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "44444444-4444-4444-8444-444444444444";

const h = vi.hoisted(() => ({
  org: {
    country: null as string | null,
    currency: "BRL",
    onboarded_at: null as string | null,
    onboarding_state: {} as Record<string, unknown>,
  },
  impedimento: null as string | null,
  contrato: {
    stripe_subscription_id: null as string | null,
    asaas_subscription_id: null as string | null,
  },
  escritas: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_APP_URL: "http://localhost:3000",
    NUVEMSHOP_ENABLED: false,
    ASAAS_ENABLED: true,
    ASAAS_BASE_URL: "https://api-sandbox.asaas.com/v3",
    ASAAS_API_KEY: "$aact_hmlg_teste",
    ASAAS_WEBHOOK_TOKEN: "",
    ASAAS_WEBHOOK_ID: "",
  },
}));
vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    throw new Error(`NEXT_REDIRECT:${destino}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: vi.fn(async () => ({ id: "u1", idioma: "pt-BR", email: "dono@qa.local" })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: ORG, name: "QA", role: "admin", country: h.org.country })),
  loadAuthUser: vi.fn(async () => ({
    id: "u1",
    email: "dono@qa.local",
    full_name: "Dona",
    organizations: [{ organization_id: ORG, organization_name: "QA", role: "admin", org_status: "active" }],
    support: null,
  })),
  mfaEmDivida: vi.fn(async () => false),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { user_metadata: {} } } }) } }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      let update: Record<string, unknown> | null = null;
      const filtros: Record<string, unknown> = {};
      const b: Record<string, unknown> = {};
      for (const m of ["select", "in", "order", "limit"]) b[m] = () => b;
      b.eq = (c: string, v: unknown) => {
        filtros[c] = v;
        return b;
      };
      b.is = (c: string, v: unknown) => {
        filtros[`is:${c}`] = v;
        return b;
      };
      b.update = (linha: Record<string, unknown>) => {
        update = linha;
        return b;
      };
      const ler = () => {
        if (update) {
          // `.is("onboarded_at", null)` que não bate = zero linhas.
          if ("is:onboarded_at" in filtros && h.org.onboarded_at !== null) return { data: [], error: null };
          h.escritas.push({ ...update });
          Object.assign(h.org, update);
          return { data: [{ id: ORG }], error: null };
        }
        if (tabela === "billing_settings") return { data: { modo: "bloquear", compra_pelo_cliente: true }, error: null };
        if (tabela === "organizations") {
          return { data: { ...h.org, settings: { billing_inicio: "sem_plano" } }, error: null };
        }
        if (tabela === "billing_contracts") {
          return {
            data: {
              status: "suspensa",
              cycle: null,
              current_period_end: null,
              stripe_subscription_id: h.contrato.stripe_subscription_id,
              stripe_assinatura_encerrada_em: null,
              asaas_subscription_id: h.contrato.asaas_subscription_id,
              asaas_assinatura_encerrada_em: null,
            },
            error: null,
          };
        }
        if (tabela === "billing_orders") return { data: null, error: null };
        throw new Error(`tabela não dublada: ${tabela}`);
      };
      b.maybeSingle = async () => ler();
      b.single = async () => ler();
      b.then = (ok: (r: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(ler()).then(ok, no);
      return b;
    },
    rpc: async (nome: string) =>
      nome === "fn_billing_impedimento_de_troca_de_gateway" ? { data: h.impedimento, error: null } : { data: null, error: null },
  }),
}));
vi.mock("@/app/app/settings/plano/assinar/_dados", () => ({
  dadosDaCompraDePlano: async () => ({
    planos: [{ code: "pro" }],
    opcoesDeParcelas: [],
    taxaMensalPercentual: 0,
    pagadorInicial: {},
    planoAtualCode: null,
    pixDisponivel: true,
    leituraFalhou: false,
  }),
}));
vi.mock("@/app/app/settings/plano/assinar/_dados-stripe", () => ({
  dadosDaAssinaturaPelaStripe: async () => ({
    provedor: "stripe",
    stripeDisponivel: true,
    planos: [],
    planoAtualCode: null,
    assinaturaAtivaPelaStripe: false,
    leituraFalhou: false,
  }),
}));
vi.mock("@/app/app/settings/plano/assinar/_passo-a-passo", () => ({
  AssinarPlanoPassoAPasso: function AssinarPlanoPassoAPasso() {
    return null;
  },
}));
vi.mock("@/app/app/settings/plano/assinar/_stripe-client", () => ({
  AssinarPelaStripeClient: function AssinarPelaStripeClient() {
    return null;
  },
}));
vi.mock("@/app/onboarding/plano/_aguardando", () => ({
  AguardandoPagamento: function AguardandoPagamento() {
    return null;
  },
}));
vi.mock("@/app/onboarding/plano/_pais", () => ({
  PaisDoPassoPlano: function PaisDoPassoPlano() {
    return null;
  },
}));

import { escolherPaisDoOnboarding } from "@/app/actions/onboarding/escolherPais";
import PlanoPage from "@/app/onboarding/plano/page";
import { provedorDaOrganizacao } from "@/lib/billing/stripe/db-supabase";
import { createAdminClient } from "@/lib/supabase/admin";

function marcas(no: ReactNode, acc: string[] = []): string[] {
  if (!no || typeof no !== "object") return acc;
  if (Array.isArray(no)) {
    no.forEach((n) => marcas(n, acc));
    return acc;
  }
  const el = no as ReactElement<{ children?: ReactNode }>;
  if (typeof el.type === "function") acc.push((el.type as { name: string }).name);
  marcas(el.props?.children, acc);
  return acc;
}

async function tela(): Promise<string[]> {
  return marcas(await PlanoPage({ searchParams: Promise.resolve({}) }));
}

beforeEach(() => {
  h.org = { country: null, currency: "BRL", onboarded_at: null, onboarding_state: {} };
  h.impedimento = null;
  h.contrato = { stripe_subscription_id: null, asaas_subscription_id: null };
  h.escritas = [];
});

describe("passo de pagamento: o país decide o provedor dos planos", () => {
  it("empresa do Brasil: o campo de país e os planos do Asaas", async () => {
    const m = await tela();
    expect(m).toContain("PaisDoPassoPlano");
    expect(m).toContain("AssinarPlanoPassoAPasso");
    expect(m).not.toContain("AssinarPelaStripeClient");
  });

  it("troca para Estados Unidos: grava país e dólar, e a página passa a mostrar a Stripe", async () => {
    expect(await escolherPaisDoOnboarding({ country: "US", organization_id: ORG })).toEqual({ ok: true, trocou: true });
    expect(h.org).toMatchObject({ country: "US", currency: "USD" });
    expect((await provedorDaOrganizacao(createAdminClient(), ORG)).provedor).toBe("stripe");

    const m = await tela();
    expect(m).toContain("PaisDoPassoPlano");
    expect(m).toContain("AssinarPelaStripeClient");
    expect(m).not.toContain("AssinarPlanoPassoAPasso");
  });

  it("de volta ao Brasil: real e Asaas outra vez", async () => {
    h.org.country = "US";
    h.org.currency = "USD";
    expect(await escolherPaisDoOnboarding({ country: "BR", organization_id: ORG })).toEqual({ ok: true, trocou: true });
    expect(h.org).toMatchObject({ country: "BR", currency: "BRL" });
    expect(await tela()).toContain("AssinarPlanoPassoAPasso");
  });

  it("o mesmo país não grava nada", async () => {
    expect(await escolherPaisDoOnboarding({ country: "BR", organization_id: ORG })).toEqual({ ok: true, trocou: false });
    expect(h.escritas).toEqual([]);
  });

  it("com assinatura viva a troca é recusada: nada gravado, segue no Asaas", async () => {
    h.impedimento = "assinatura_viva";
    expect(await escolherPaisDoOnboarding({ country: "US", organization_id: ORG })).toEqual({
      ok: false,
      error: "pais_com_assinatura_viva",
    });
    expect(h.escritas).toEqual([]);
    expect(h.org.country).toBeNull();
    expect((await provedorDaOrganizacao(createAdminClient(), ORG)).provedor).toBe("asaas");
  });

  it("país fora da lista oferecida: a action recusa pelo Zod", async () => {
    expect(await escolherPaisDoOnboarding({ country: "ZZ", organization_id: ORG })).toEqual({
      ok: false,
      error: "invalid_input",
    });
    expect(h.escritas).toEqual([]);
  });

  it("empresa com país fora da lista: só o campo de país, sem planos, até a escolha", async () => {
    h.org.country = "MX";
    const m = await tela();
    expect(m).toContain("PaisDoPassoPlano");
    expect(m).not.toContain("AssinarPlanoPassoAPasso");
    expect(m).not.toContain("AssinarPelaStripeClient");
  });
});
