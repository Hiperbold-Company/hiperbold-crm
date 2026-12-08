/**
 * 1130 (D-253, 3ª auditoria, BAIXO): o portal da Stripe dos planos (trocar
 * cartão, cancelar) exige só a chave da Stripe configurada. Com a venda
 * desligada (`STRIPE_PLANOS_ENABLED=false` ou `billing_settings.compra_pelo_cliente`
 * desligada), quem já assina segue abrindo o portal — mesma decisão 18 do
 * cancelar do Asaas. O checkout segue com o portão completo e responde 503.
 *
 * Fronteiras dubladas: sessão (`requireRole`, `requireSupportWrite`), env, o
 * banco (cliente admin falso, por tabela) e a rede (`fetch` global da Stripe).
 * O portão (`portaoDaStripe`), `compraLigada`, `provedorDaOrganizacao` e o
 * cliente da Stripe rodam de verdade.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import type { AuthUser } from "@/lib/auth/types";
import { MARCA_DO_PORTAL } from "@/lib/billing/stripe/cliente";

const ENV = vi.hoisted(() => ({
  STRIPE_PLANOS_ENABLED: false,
  STRIPE_PLANOS_SECRET_KEY: "sk_test_0123456789abcdef",
  STRIPE_PLANOS_WEBHOOK_SECRET: "whsec_x",
  NEXT_PUBLIC_APP_URL: "https://crm.exemplo.com",
  UPSTASH_REDIS_REST_URL: "",
  UPSTASH_REDIS_REST_TOKEN: "",
}));

const LINHAS = vi.hoisted(() => ({
  compra_pelo_cliente: false as boolean,
}));

vi.mock("@/lib/env", () => ({ env: ENV }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => {
    const linha = (tabela: string): Record<string, unknown> | null => {
      if (tabela === "organizations") return { country: "US" };
      if (tabela === "billing_contracts")
        return {
          stripe_subscription_id: "sub_vivaportal1",
          stripe_assinatura_encerrada_em: null,
          asaas_subscription_id: null,
          asaas_assinatura_encerrada_em: null,
        };
      if (tabela === "billing_stripe_clientes") return { stripe_customer_id: "cus_portal1" };
      if (tabela === "billing_settings") return { compra_pelo_cliente: LINHAS.compra_pelo_cliente };
      return null;
    };
    return {
      from: (tabela: string) => {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: linha(tabela), error: null }),
        };
        return q;
      },
    };
  }),
}));

const ORG = "a1130000-0000-4000-8000-0000000000f1";
const URL_DO_PORTAL = "https://billing.stripe.com/p/session/test_portal1";

const fetchDaStripe = vi.fn(async (url: string, _init?: RequestInit) => {
  // A configuração fixa do portal (sem troca de plano) que o cliente procura antes de abrir a sessão.
  if (url.includes("/billing_portal/configurations?")) {
    return new Response(
      JSON.stringify({ data: [{ id: "bpc_1", active: true, metadata: { hiperbold_portal: MARCA_DO_PORTAL }, features: { subscription_update: { enabled: false } } }] }),
      { status: 200 },
    );
  }
  if (url.endsWith("/billing_portal/sessions")) {
    return new Response(JSON.stringify({ id: "bps_1", url: URL_DO_PORTAL }), { status: 200 });
  }
  return new Response(JSON.stringify({ error: { message: "inesperado" } }), { status: 400 });
});

function sessaoAdmin(): void {
  const user = { id: "user-1", email: "u@example.com", idioma: "pt-BR" } as unknown as AuthUser;
  vi.mocked(requireRole).mockResolvedValue({ ok: true, user, org: { orgId: ORG, name: "Org", role: "admin" } } as never);
}

function post(caminho: string, corpo: unknown = {}): Request {
  return new Request(`http://localhost${caminho}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchDaStripe);
  fetchDaStripe.mockClear();
  ENV.STRIPE_PLANOS_ENABLED = false;
  ENV.STRIPE_PLANOS_SECRET_KEY = "sk_test_0123456789abcdef";
  LINHAS.compra_pelo_cliente = false;
  sessaoAdmin();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("portal da Stripe dos planos com a venda desligada", () => {
  it("STRIPE_PLANOS_ENABLED=false e compra pelo cliente desligada: o portal abre (200, url da Stripe)", async () => {
    const { POST } = await import("@/app/api/v1/billing/stripe/portal/route");
    const r = await POST(post("/api/v1/billing/stripe/portal"));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ data: { url: URL_DO_PORTAL } });
    const sessoes = fetchDaStripe.mock.calls.filter((c) => String(c[0]).endsWith("/billing_portal/sessions"));
    expect(sessoes).toHaveLength(1);
    expect(new URLSearchParams(String(sessoes[0]![1]?.body)).get("configuration")).toBe("bpc_1");
  });

  it("venda ligada no env mas compra pelo cliente desligada: o portal abre", async () => {
    ENV.STRIPE_PLANOS_ENABLED = true;
    const { POST } = await import("@/app/api/v1/billing/stripe/portal/route");
    const r = await POST(post("/api/v1/billing/stripe/portal"));
    expect(r.status).toBe(200);
  });

  it("sem chave da Stripe: o portal responde 503 e nada vai à rede", async () => {
    ENV.STRIPE_PLANOS_SECRET_KEY = "";
    const { POST } = await import("@/app/api/v1/billing/stripe/portal/route");
    const r = await POST(post("/api/v1/billing/stripe/portal"));
    expect(r.status).toBe(503);
    expect(fetchDaStripe).not.toHaveBeenCalled();
  });

  it("papel insuficiente continua barrado no portal", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: { code: "forbidden", message: "x" } }), { status: 403 }),
    } as never);
    const { POST } = await import("@/app/api/v1/billing/stripe/portal/route");
    const r = await POST(post("/api/v1/billing/stripe/portal"));
    expect(r.status).toBe(403);
    expect(fetchDaStripe).not.toHaveBeenCalled();
  });
});

describe("checkout da Stripe dos planos segue com o portão completo", () => {
  const corpo = { plan_code: "pro", ciclo: "monthly", termos_versao: "x" };

  it("STRIPE_PLANOS_ENABLED=false: 503 stripe_desligada, nada vai à rede", async () => {
    const { POST } = await import("@/app/api/v1/billing/stripe/checkout/route");
    const r = await POST(post("/api/v1/billing/stripe/checkout", corpo));
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: { code: "stripe_desligada" } });
    expect(fetchDaStripe).not.toHaveBeenCalled();
  });

  it("env ligado mas compra pelo cliente desligada: 503 stripe_desligada", async () => {
    ENV.STRIPE_PLANOS_ENABLED = true;
    const { POST } = await import("@/app/api/v1/billing/stripe/checkout/route");
    const r = await POST(post("/api/v1/billing/stripe/checkout", corpo));
    expect(r.status).toBe(503);
    expect(fetchDaStripe).not.toHaveBeenCalled();
  });
});
