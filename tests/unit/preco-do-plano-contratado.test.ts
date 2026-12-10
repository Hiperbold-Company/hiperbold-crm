import { describe, expect, it, vi } from "vitest";

import {
  precoDoCicloContratado,
  precoDoPlanoContratado,
} from "@/lib/billing/planos/preco-do-plano-contratado";

const plano = {
  price_monthly_cents: 9900,
  price_semiannual_cents: 50000,
  price_yearly_cents: 90000,
};

describe("precoDoCicloContratado", () => {
  it("mensal: preço por mês", () => {
    expect(precoDoCicloContratado({ cycle: "monthly", billing_plans: plano })).toEqual({
      centavos: 9900,
      periodo: "mes",
    });
  });
  it("semestral e anual: o preço do ciclo, com o período certo", () => {
    expect(precoDoCicloContratado({ cycle: "semiannual", billing_plans: plano })).toEqual({
      centavos: 50000,
      periodo: "semestre",
    });
    expect(precoDoCicloContratado({ cycle: "yearly", billing_plans: plano })).toEqual({
      centavos: 90000,
      periodo: "ano",
    });
  });
  it("ciclo sem preço no catálogo cai no mensal; ciclo nulo também", () => {
    expect(
      precoDoCicloContratado({
        cycle: "yearly",
        billing_plans: { ...plano, price_yearly_cents: null },
      }),
    ).toEqual({ centavos: 9900, periodo: "mes" });
    expect(precoDoCicloContratado({ cycle: null, billing_plans: plano })?.periodo).toBe("mes");
  });
  it("sem contrato, sem plano ou preço zero: null", () => {
    expect(precoDoCicloContratado(null)).toBeNull();
    expect(precoDoCicloContratado({ cycle: "monthly", billing_plans: null })).toBeNull();
    expect(
      precoDoCicloContratado({
        cycle: "monthly",
        billing_plans: { ...plano, price_monthly_cents: 0 },
      }),
    ).toBeNull();
  });
});

describe("precoDoPlanoContratado", () => {
  function admin(resultado: { data: unknown; error: { message: string } | null }) {
    const eq = vi.fn().mockReturnValue({ maybeSingle: () => Promise.resolve(resultado) });
    return { from: () => ({ select: () => ({ eq }) }), eq };
  }

  it("filtra pela organização e devolve o preço", async () => {
    const a = admin({ data: { cycle: "monthly", billing_plans: plano }, error: null });
    const r = await precoDoPlanoContratado(a as never, "org-1");
    expect(r).toEqual({ centavos: 9900, periodo: "mes" });
    expect(a.eq).toHaveBeenCalledWith("organization_id", "org-1");
  });

  it("erro de leitura vira null com warn, sem lançar", async () => {
    const warn = vi.fn();
    const a = admin({ data: null, error: { message: "boom" } });
    const r = await precoDoPlanoContratado(a as never, "org-1", { warn } as never);
    expect(r).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe("precoDoCicloContratado em dólar (empresa da Stripe)", () => {
  const plano = {
    price_monthly_cents: 44900,
    price_semiannual_cents: null,
    price_yearly_cents: null,
    price_monthly_usd_cents: 8900,
    price_semiannual_usd_cents: null,
    price_yearly_usd_cents: null,
  };

  it("lê a coluna em dólar e marca a moeda USD", () => {
    expect(precoDoCicloContratado({ cycle: "monthly", billing_plans: plano }, "USD")).toEqual({
      centavos: 8900,
      periodo: "mes",
      moeda: "USD",
    });
  });

  it("sem preço em dólar não mostra o valor em reais como se fosse dólar", () => {
    expect(
      precoDoCicloContratado(
        { cycle: "monthly", billing_plans: { ...plano, price_monthly_usd_cents: null } },
        "USD",
      ),
    ).toBeNull();
  });

  it("em reais continua igual (sem moeda = BRL)", () => {
    expect(precoDoCicloContratado({ cycle: "monthly", billing_plans: plano })).toEqual({
      centavos: 44900,
      periodo: "mes",
    });
  });
});
