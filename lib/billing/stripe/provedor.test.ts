import { describe, expect, it } from "vitest";

import { assinaturaVivaEmAlgumGateway, paisNormalizado, provedorDosPlanos, type ContratoDoProvedor } from "./provedor";

describe("provedorDosPlanos", () => {
  it("país Estados Unidos assina pela Stripe, em qualquer grafia", () => {
    expect(provedorDosPlanos("US")).toBe("stripe");
    expect(provedorDosPlanos(" us ")).toBe("stripe");
  });

  it("Brasil, outro país, vazio ou desconhecido seguem no Asaas", () => {
    for (const pais of ["BR", "br", "PT", "USA", "", "  ", null, undefined]) {
      expect(provedorDosPlanos(pais)).toBe("asaas");
    }
  });
});

describe("provedorDosPlanos: o contrato decide antes do país (cenário B da auditoria)", () => {
  const SEM: ContratoDoProvedor = { stripeSubscriptionId: null, stripeEncerradaEm: null, asaasSubscriptionId: null, asaasEncerradaEm: null };
  const STRIPE_VIVA: ContratoDoProvedor = { ...SEM, stripeSubscriptionId: "sub_1" };
  const ASAAS_VIVA: ContratoDoProvedor = { ...SEM, asaasSubscriptionId: "sub_asaas" };

  it("assinou pela Stripe e voltou o país para BR: continua na Stripe", () => {
    expect(provedorDosPlanos("BR", STRIPE_VIVA)).toBe("stripe");
    expect(provedorDosPlanos(null, STRIPE_VIVA)).toBe("stripe");
  });

  it("assinou pelo Asaas e trocou o país para US: continua no Asaas", () => {
    expect(provedorDosPlanos("US", ASAAS_VIVA)).toBe("asaas");
  });

  it("assinatura encerrada não prende: vale o país", () => {
    expect(provedorDosPlanos("BR", { ...STRIPE_VIVA, stripeEncerradaEm: "2026-12-01T00:00:00Z" })).toBe("asaas");
    expect(provedorDosPlanos("US", { ...ASAAS_VIVA, asaasEncerradaEm: "2026-12-01T00:00:00Z" })).toBe("stripe");
    expect(provedorDosPlanos("US", SEM)).toBe("stripe");
    expect(provedorDosPlanos("BR", null)).toBe("asaas");
  });

  it("as duas vivas (legado): fica na Stripe, onde o portal deixa cancelar", () => {
    expect(provedorDosPlanos("BR", { ...STRIPE_VIVA, asaasSubscriptionId: "sub_asaas" })).toBe("stripe");
  });

  it("assinaturaVivaEmAlgumGateway e paisNormalizado (nulo e vazio são Brasil)", () => {
    expect(assinaturaVivaEmAlgumGateway(SEM)).toBe(false);
    expect(assinaturaVivaEmAlgumGateway(null)).toBe(false);
    expect(assinaturaVivaEmAlgumGateway(STRIPE_VIVA)).toBe(true);
    expect(assinaturaVivaEmAlgumGateway(ASAAS_VIVA)).toBe(true);
    expect(paisNormalizado(null)).toBe("BR");
    expect(paisNormalizado(" ")).toBe("BR");
    expect(paisNormalizado("us")).toBe("US");
  });
});
