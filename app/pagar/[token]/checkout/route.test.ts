/**
 * POST /pagar/<código>/checkout: a auditoria grava o IP numa coluna `inet`. Só IP válido ou `null` chega
 * a ela (`ipDoClienteParaInet`); o texto do balde de limite (`sem-ip`) e cabeçalho malformado nunca.
 * Bordas trocadas por dublê: o banco (adaptador do link, em memória), o HTTP da Stripe (fetch falso), o
 * e-mail do admin e a escrita da auditoria. A regra do link e o checkout são os reais.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { criarClienteStripePlanos } from "@/lib/billing/stripe/cliente";
import { hashDoCodigo, novoCodigo } from "@/lib/billing/link-de-pagamento/codigo";
import type { DependenciasDoLink } from "@/lib/billing/link-de-pagamento/link";
import { VERSAO_DOS_TERMOS_EM_INGLES } from "@/lib/legal/termos-do-pais";

const ORG = "11111111-1111-4111-8111-111111111111";
const PLANO_ID = "33333333-3333-4333-8333-333333333333";
const CODIGO = novoCodigo();

const auditado = vi.fn();
vi.mock("@/lib/audit", () => ({ audit: (e: unknown) => auditado(e) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.exemplo.com" } }));
const emailDoAdmin = vi.fn<() => Promise<string | null>>();
const avisado = vi.fn();
vi.mock("@/lib/cobranca/emails", () => ({ emailDoAdminDaEmpresa: () => emailDoAdmin() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: (...a: unknown[]) => avisado(...a), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/billing/link-de-pagamento/dependencias", () => ({
  dependenciasDoLink: (): DependenciasDoLink => {
    const fetch = (async (url: string) =>
      new Response(
        JSON.stringify(url.includes("/customers") ? { id: "cus_novo" } : { id: "cs_1", url: "https://checkout.stripe.com/c/pay/cs_1" }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof globalThis.fetch;
    const cliente = criarClienteStripePlanos({ chave: "sk_test_0123456789abcdef", fetch });
    return {
      db: {
        resolver: async (hash) => (hash === hashDoCodigo(CODIGO) ? { id: "55555555-5555-4555-8555-555555555555", organizationId: ORG, criadoPor: "22222222-2222-4222-8222-222222222222", emailDeCobranca: null } : null),
        empresa: async () => ({ nome: "Gilson Realtor", pais: "US" }),
        contrato: async () => ({ planId: PLANO_ID, planCode: "pro", cycle: "monthly" }),
      },
      stripe: {
        lerPlanoAVenda: async () => ({ id: PLANO_ID, code: "pro", name: "Pro", usd: { monthly: 4900, semiannual: null, yearly: null } }),
        lerContrato: async () => null,
        lerImpedimento: async () => null,
        lerCliente: async () => null,
        vincularCliente: async (_o, _m, c) => c,
        nomeDaOrganizacao: async () => "Gilson Realtor",
        registrarSessaoDeCheckout: async () => "registrada",
        encerrarSessaoDeCheckout: async () => undefined,
      },
      venda: async () => ({ ok: true, modo: "teste", cliente }),
      limitar: async () => true,
    };
  },
}));

const { POST } = await import("./route");

function pedido(cabecalhos: Record<string, string>): Request {
  // A empresa do link é dos EUA: o aceite é o dos Termos em inglês.
  const corpo = new URLSearchParams({ termos: VERSAO_DOS_TERMOS_EM_INGLES });
  return new Request(`https://crm.exemplo.com/pagar/${CODIGO}/checkout`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...cabecalhos },
    body: corpo.toString(),
  });
}

async function postar(cabecalhos: Record<string, string>) {
  return POST(pedido(cabecalhos), { params: Promise.resolve({ token: CODIGO }) });
}

beforeEach(() => {
  auditado.mockReset();
  avisado.mockReset();
  emailDoAdmin.mockReset();
  emailDoAdmin.mockResolvedValue("admin.antigo@gilson.com");
});

describe("POST /pagar/<código>/checkout — IP da auditoria", () => {
  it("com IP válido: vai ao Checkout e audita esse IP, sem o código", async () => {
    const r = await postar({ "x-forwarded-for": "203.0.113.9" });
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("https://checkout.stripe.com/c/pay/cs_1");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    expect(auditado).toHaveBeenCalledTimes(1);
    const entrada = auditado.mock.calls[0]![0] as { action: string; ip: unknown; organizationId: string };
    expect(entrada).toMatchObject({ action: "billing.payment_link_checkout_started", organizationId: ORG, ip: "203.0.113.9" });
    // O aceite auditado é o texto que vale para a empresa do link (EUA: os Termos em inglês).
    expect(entrada).toMatchObject({ metadata: { termos_versao: VERSAO_DOS_TERMOS_EM_INGLES } });
    expect(JSON.stringify(entrada)).not.toContain(CODIGO);
  });

  it("sem IP: audita null, nunca o texto do balde `sem-ip`", async () => {
    await postar({});
    expect((auditado.mock.calls[0]![0] as { ip: unknown }).ip).toBeNull();
  });

  it("cabeçalho que não é IP: audita null (a coluna é inet)", async () => {
    await postar({ "x-forwarded-for": "lixo-que-nao-e-ip" });
    expect((auditado.mock.calls[0]![0] as { ip: unknown }).ip).toBeNull();
  });
});

describe("POST /pagar/<código>/checkout — empresa sem administrador", () => {
  it("volta com erro=sem_admin, avisa no log sem o código e não audita checkout", async () => {
    emailDoAdmin.mockResolvedValue(null);
    const r = await postar({ "x-request-id": "req-1" });
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe(`/pagar/${CODIGO}?erro=sem_admin`);
    expect(avisado).toHaveBeenCalledWith("pagar_link_sem_admin", { requestId: "req-1", organization_id: ORG });
    expect(JSON.stringify(avisado.mock.calls)).not.toContain(CODIGO);
    expect(auditado).not.toHaveBeenCalled();
  });

  it("leitura do admin que falha continua em erro=falhou", async () => {
    emailDoAdmin.mockRejectedValue(new Error("x"));
    const r = await postar({});
    expect(r.headers.get("location")).toBe(`/pagar/${CODIGO}?erro=falhou`);
    expect(auditado).not.toHaveBeenCalled();
  });
});
