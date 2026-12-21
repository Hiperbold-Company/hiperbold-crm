/**
 * POST /api/v1/billing/stripe/checkout: a versão dos Termos que a compra aceita é a do PAÍS da empresa
 * (US: inglês; demais: português). Sem rede: portão, banco, cliente da Stripe e `iniciarCheckoutStripe` são dublês.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { VERSAO_DOS_TERMOS } from "@/lib/legal/versao-dos-termos";
import { VERSAO_DOS_TERMOS_EM_INGLES } from "@/lib/legal/termos-do-pais";

const m = vi.hoisted(() => ({
  requireSupportWrite: vi.fn(),
  portaoDaStripe: vi.fn(),
  checkRateLimit: vi.fn(),
  iniciarCheckoutStripe: vi.fn(),
  audit: vi.fn(),
  precisaPagar: vi.fn(),
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: m.requireSupportWrite }));
vi.mock("@/lib/billing/stripe/rota", () => ({ portaoDaStripe: m.portaoDaStripe }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: m.checkRateLimit }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/onboarding/precisa-pagar", () => ({ precisaPagarAntesDeConfigurar: m.precisaPagar }));
vi.mock("@/lib/billing/stripe/db-supabase", () => ({ dbDaStripePlanos: vi.fn(() => ({})) }));
vi.mock("@/lib/billing/stripe/cliente", () => ({ criarClienteStripePlanos: vi.fn(() => ({})) }));
vi.mock("@/lib/billing/stripe/checkout", async (orig) => ({
  ...(await orig<typeof import("@/lib/billing/stripe/checkout")>()),
  iniciarCheckoutStripe: m.iniciarCheckoutStripe,
}));

import { POST } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";

function portao(pais: string | null) {
  return {
    ok: true,
    t: (s: string) => s,
    orgId: ORG,
    user: { id: "22222222-2222-4222-8222-222222222222" },
    admin: {},
    config: { habilitado: true, chave: "sk_test_x", modo: "test" },
    pais,
  };
}

function chamar(corpo: unknown) {
  return POST(
    new Request("http://localhost/api/v1/billing/stripe/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(corpo),
    }),
  );
}

const base = { plan_code: "pro", ciclo: "monthly" };

beforeEach(() => {
  vi.clearAllMocks();
  m.requireSupportWrite.mockResolvedValue(null);
  m.checkRateLimit.mockResolvedValue({ allowed: true });
  m.precisaPagar.mockResolvedValue(false);
  m.iniciarCheckoutStripe.mockResolvedValue({ ok: true, url: "https://checkout.stripe.test/s/1" });
});

describe("checkout da Stripe: versão dos Termos por país", () => {
  it("organização US: aceita a versão em inglês e a repassa ao checkout e à auditoria", async () => {
    m.portaoDaStripe.mockResolvedValue(portao("US"));
    const res = await chamar({ ...base, termos_versao: VERSAO_DOS_TERMOS_EM_INGLES });
    expect(VERSAO_DOS_TERMOS_EM_INGLES).toBe("en-2026-12-20");
    expect(res.status).toBe(200);
    expect((await res.json()).data.url).toBe("https://checkout.stripe.test/s/1");
    expect(m.iniciarCheckoutStripe.mock.calls[0]?.[1]).toMatchObject({ organizationId: ORG, termosVersao: "en-2026-12-20" });
    expect(m.audit.mock.calls[0]?.[0].metadata.termos_versao).toBe("en-2026-12-20");
  });

  it("organização BR: aceita a versão em português", async () => {
    m.portaoDaStripe.mockResolvedValue(portao("BR"));
    const res = await chamar({ ...base, termos_versao: VERSAO_DOS_TERMOS });
    expect(res.status).toBe(200);
    expect(m.iniciarCheckoutStripe.mock.calls[0]?.[1].termosVersao).toBe(VERSAO_DOS_TERMOS);
  });

  it("organização sem país: cai na versão em português", async () => {
    m.portaoDaStripe.mockResolvedValue(portao(null));
    const res = await chamar({ ...base, termos_versao: VERSAO_DOS_TERMOS });
    expect(res.status).toBe(200);
    expect(m.iniciarCheckoutStripe.mock.calls[0]?.[1].termosVersao).toBe(VERSAO_DOS_TERMOS);
  });

  it("US com a versão em português (aceite do texto errado): 409 termos_desatualizados, sem Stripe", async () => {
    m.portaoDaStripe.mockResolvedValue(portao("US"));
    const res = await chamar({ ...base, termos_versao: VERSAO_DOS_TERMOS });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("termos_desatualizados");
    expect(m.iniciarCheckoutStripe).not.toHaveBeenCalled();
  });

  it("BR com a versão em inglês: 409 termos_desatualizados, sem Stripe", async () => {
    m.portaoDaStripe.mockResolvedValue(portao("BR"));
    const res = await chamar({ ...base, termos_versao: VERSAO_DOS_TERMOS_EM_INGLES });
    expect(res.status).toBe(409);
    expect(m.iniciarCheckoutStripe).not.toHaveBeenCalled();
  });

  it("sem termos_versao no corpo (sem aceite): 422 e a Stripe não é chamada", async () => {
    m.portaoDaStripe.mockResolvedValue(portao("US"));
    const res = await chamar(base);
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("validation_failed");
    expect(m.iniciarCheckoutStripe).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
});
