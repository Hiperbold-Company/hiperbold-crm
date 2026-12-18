/**
 * A volta do Checkout da Stripe dos planos depende de ONDE a compra nasceu, decidido no servidor:
 *
 *  - passo de pagamento do onboarding → `/onboarding/plano?checkout=sucesso|cancelado`, onde a tela
 *    mostra "confirmando pagamento" (antes caía em `/app/settings/plano/assinar`, que o layout de
 *    `/app` mandava para `/onboarding`, e a pessoa via o seletor de planos de novo);
 *  - Configurações › Plano → `/app/settings/plano/assinar?checkout=sucesso|cancelado`, como antes.
 *
 * O destino final sai de uma lista fechada (`destinoDoRetornoDoCartao`); `para` desconhecido cai no
 * passo do onboarding e nunca é refletido.
 */
import { describe, expect, it, vi } from "vitest";

import {
  CAMINHO_DA_VOLTA_DA_STRIPE_CANCELADO,
  CAMINHO_DA_VOLTA_DA_STRIPE_CANCELADO_NO_ONBOARDING,
  CAMINHO_DA_VOLTA_DA_STRIPE_SUCESSO,
  CAMINHO_DA_VOLTA_DA_STRIPE_SUCESSO_NO_ONBOARDING,
  destinoDoRetornoDoCartao,
} from "@/lib/billing/asaas/retorno-do-cartao";
import { iniciarCheckoutStripe, urlsDeVoltaDaStripe, type DbDaStripePlanos, type OrigemDaCompra } from "@/lib/billing/stripe/checkout";
import { criarClienteStripePlanos } from "@/lib/billing/stripe/cliente";

const ORG = "11111111-1111-4111-8111-111111111111";

function db(): DbDaStripePlanos {
  return {
    lerPlanoAVenda: vi.fn(async () => ({ id: "p1", code: "pro", name: "Pro", usd: { monthly: 3900, semiannual: null, yearly: null } })),
    lerContrato: vi.fn(async () => null),
    lerImpedimento: vi.fn(async () => null),
    lerCliente: vi.fn(async () => "cus_existente"),
    vincularCliente: vi.fn(async (_o, _m, c: string) => c),
    nomeDaOrganizacao: vi.fn(async () => "Loja"),
    registrarSessaoDeCheckout: vi.fn(async () => "registrada"),
    encerrarSessaoDeCheckout: vi.fn(async () => undefined),
  };
}

/** A sessão criada na Stripe (fetch dublado): devolve as URLs de volta que foram enviadas. */
async function voltasDaSessao(origem: OrigemDaCompra | undefined) {
  let corpo = "";
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    corpo = String(init.body);
    return new Response(JSON.stringify({ id: "cs_1", url: "https://checkout.stripe.com/x" }), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  const r = await iniciarCheckoutStripe(
    {
      db: db(),
      cliente: criarClienteStripePlanos({ chave: "sk_test_0123456789abcdef", fetch }),
      modo: "teste",
      urlDoApp: "https://crm.exemplo.com",
      ...(origem ? { origem } : {}),
    },
    { organizationId: ORG, actorId: "u1", planCode: "pro", ciclo: "monthly", termosVersao: "v1" },
  );
  expect(r.ok).toBe(true);
  const body = new URLSearchParams(corpo);
  return { sucesso: body.get("success_url"), cancelado: body.get("cancel_url") };
}

describe("urlsDeVoltaDaStripe pela origem da compra", () => {
  it("onboarding: a ponte leva às chaves do onboarding", () => {
    expect(urlsDeVoltaDaStripe("https://crm.exemplo.com/x", "onboarding")).toEqual({
      sucesso: "https://crm.exemplo.com/voltar-do-pagamento?para=stripe-onboarding-sucesso",
      cancelado: "https://crm.exemplo.com/voltar-do-pagamento?para=stripe-onboarding-cancelado",
      portal: "https://crm.exemplo.com/voltar-do-pagamento?para=plano",
    });
  });

  it("configurações (e o padrão): as chaves de sempre", () => {
    const esperado = {
      sucesso: "https://crm.exemplo.com/voltar-do-pagamento?para=stripe-sucesso",
      cancelado: "https://crm.exemplo.com/voltar-do-pagamento?para=stripe-cancelado",
      portal: "https://crm.exemplo.com/voltar-do-pagamento?para=plano",
    };
    expect(urlsDeVoltaDaStripe("https://crm.exemplo.com", "configuracoes")).toEqual(esperado);
    expect(urlsDeVoltaDaStripe("https://crm.exemplo.com")).toEqual(esperado);
  });
});

describe("a sessão do Checkout leva a volta da origem", () => {
  it("compra do onboarding", async () => {
    expect(await voltasDaSessao("onboarding")).toEqual({
      sucesso: "https://crm.exemplo.com/voltar-do-pagamento?para=stripe-onboarding-sucesso",
      cancelado: "https://crm.exemplo.com/voltar-do-pagamento?para=stripe-onboarding-cancelado",
    });
  });

  it("compra de Configurações (sem origem informada também)", async () => {
    const esperado = {
      sucesso: "https://crm.exemplo.com/voltar-do-pagamento?para=stripe-sucesso",
      cancelado: "https://crm.exemplo.com/voltar-do-pagamento?para=stripe-cancelado",
    };
    expect(await voltasDaSessao("configuracoes")).toEqual(esperado);
    expect(await voltasDaSessao(undefined)).toEqual(esperado);
  });
});

describe("destinoDoRetornoDoCartao: os dois destinos da Stripe, de lista fechada", () => {
  it("onboarding volta ao passo de pagamento com o estado da volta", () => {
    expect(destinoDoRetornoDoCartao("stripe-onboarding-sucesso")).toBe(CAMINHO_DA_VOLTA_DA_STRIPE_SUCESSO_NO_ONBOARDING);
    expect(CAMINHO_DA_VOLTA_DA_STRIPE_SUCESSO_NO_ONBOARDING).toBe("/onboarding/plano?checkout=sucesso");
    expect(destinoDoRetornoDoCartao("stripe-onboarding-cancelado")).toBe("/onboarding/plano?checkout=cancelado");
    expect(CAMINHO_DA_VOLTA_DA_STRIPE_CANCELADO_NO_ONBOARDING).toBe("/onboarding/plano?checkout=cancelado");
  });

  it("configurações volta à tela Assinar, como antes", () => {
    expect(destinoDoRetornoDoCartao("stripe-sucesso")).toBe(CAMINHO_DA_VOLTA_DA_STRIPE_SUCESSO);
    expect(destinoDoRetornoDoCartao("stripe-cancelado")).toBe(CAMINHO_DA_VOLTA_DA_STRIPE_CANCELADO);
  });

  it("valor desconhecido ou URL injetada não é refletido", () => {
    expect(destinoDoRetornoDoCartao("https://mal.exemplo/x")).toBe("/onboarding/plano");
    expect(destinoDoRetornoDoCartao("stripe-onboarding-sucesso/../../x")).toBe("/onboarding/plano");
  });
});
