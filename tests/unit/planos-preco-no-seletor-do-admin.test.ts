/**
 * Admin › tenant › Plano › "Trocar plano": cada plano aparece com o preço NA MOEDA EM QUE A EMPRESA É
 * COBRADA, decidida pelo mesmo `provedorDosPlanos` que a compra usa (contrato vivo primeiro, país
 * depois). Stripe → dólar (`price_monthly_usd_cents`); Asaas → real (`price_monthly_cents`). Plano
 * sem preço em dólar numa empresa cobrada em dólar aparece como "sem preço em dólar", não some.
 */
import { describe, expect, it } from "vitest";

import { cobrancaDoSeletor, precoNoSeletor } from "@/lib/billing/planos/preco-no-seletor";
import type { ContratoDoProvedor } from "@/lib/billing/stripe/provedor";
import { formatCentsBRL, formatCentsUSD } from "@/lib/money";

const SEM_CONTRATO: ContratoDoProvedor = {
  stripeSubscriptionId: null,
  stripeEncerradaEm: null,
  asaasSubscriptionId: null,
  asaasEncerradaEm: null,
};
const STRIPE_VIVA: ContratoDoProvedor = { ...SEM_CONTRATO, stripeSubscriptionId: "sub_1" };
const ASAAS_VIVA: ContratoDoProvedor = { ...SEM_CONTRATO, asaasSubscriptionId: "sub_a" };

const PRO = { price_monthly_cents: 19700, price_monthly_usd_cents: 3900 };
const ILIMITADO = { price_monthly_cents: 0, price_monthly_usd_cents: null };

describe("cobrancaDoSeletor", () => {
  it("Estados Unidos sem assinatura: dólar pela Stripe, por causa do país", () => {
    expect(cobrancaDoSeletor("US", SEM_CONTRATO)).toEqual({ provedor: "stripe", moeda: "USD", motivo: "pais", pais: "US" });
  });

  it("Brasil, Portugal ou país vazio sem assinatura: real pelo Asaas, por causa do país (vazio é Brasil)", () => {
    expect(cobrancaDoSeletor("BR", null)).toEqual({ provedor: "asaas", moeda: "BRL", motivo: "pais", pais: "BR" });
    expect(cobrancaDoSeletor("PT", null)).toMatchObject({ provedor: "asaas", moeda: "BRL", pais: "PT" });
    expect(cobrancaDoSeletor(null, null)).toMatchObject({ provedor: "asaas", pais: "BR" });
  });

  it("contrato vivo vence o país: Stripe viva com país BR segue em dólar, e o motivo é a assinatura", () => {
    expect(cobrancaDoSeletor("BR", STRIPE_VIVA)).toMatchObject({ provedor: "stripe", moeda: "USD", motivo: "assinatura" });
  });

  it("Asaas viva com país US segue em real, e o motivo é a assinatura", () => {
    expect(cobrancaDoSeletor("US", ASAAS_VIVA)).toMatchObject({ provedor: "asaas", moeda: "BRL", motivo: "assinatura" });
  });

  it("assinatura encerrada não decide: volta a valer o país", () => {
    expect(cobrancaDoSeletor("US", { ...ASAAS_VIVA, asaasEncerradaEm: "2026-11-01T00:00:00Z" })).toMatchObject({
      provedor: "stripe",
      motivo: "pais",
    });
  });
});

describe("precoNoSeletor", () => {
  it("Stripe: o preço mensal em dólar", () => {
    expect(precoNoSeletor(PRO, "stripe")).toEqual({ tipo: "preco", texto: formatCentsUSD(3900) });
    expect(formatCentsUSD(3900)).toContain("39,00");
  });

  it("Asaas: o preço mensal em real, como antes", () => {
    expect(precoNoSeletor(PRO, "asaas")).toEqual({ tipo: "preco", texto: formatCentsBRL(19700) });
  });

  it("Stripe com plano sem preço em dólar (o ilimitado): sem preço em dólar, não esconde", () => {
    expect(precoNoSeletor(ILIMITADO, "stripe")).toEqual({ tipo: "sem_preco_em_dolar" });
  });

  it("Asaas com plano sem preço em dólar: mostra o real normalmente", () => {
    expect(precoNoSeletor(ILIMITADO, "asaas")).toEqual({ tipo: "preco", texto: formatCentsBRL(0) });
  });
});
