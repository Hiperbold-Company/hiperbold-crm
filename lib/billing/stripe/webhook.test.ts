import { createHmac } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { configDaStripePlanos } from "./config";
import type { AssinaturaDaStripe } from "./cliente";
import { eventoVerificado, processarEventoStripe, type DependenciasDoWebhook } from "./webhook";

const SEGREDO = "whsec_teste_0123456789";
const AGORA = new Date("2026-12-03T12:00:00Z");
const T = Math.floor(AGORA.getTime() / 1000);
const ORG = "11111111-1111-4111-8111-111111111111";

function assinar(corpo: string, t = T, segredo = SEGREDO): string {
  return `t=${t},v1=${createHmac("sha256", segredo).update(`${t}.${corpo}`).digest("hex")}`;
}

function evento(tipo: string, objeto: Record<string, unknown>, id = "evt_1abc"): string {
  return JSON.stringify({ id, type: tipo, data: { object: objeto } });
}

const ASSINATURA: AssinaturaDaStripe = {
  id: "sub_123",
  customer: "cus_abc",
  status: "active",
  cancel_at_period_end: false,
  cancel_at: null,
  metadata: { organization_id: ORG, plan_id: "33333333-3333-4333-8333-333333333333", ciclo: "monthly" },
  items: { data: [{ current_period_start: 1764763200, current_period_end: 1767441600 }] },
};

describe("eventoVerificado (assinatura do webhook)", () => {
  const corpo = evento("invoice.paid", { id: "in_1" });

  it("válida: devolve o evento", () => {
    expect(eventoVerificado(corpo, assinar(corpo), SEGREDO, AGORA)).toEqual({ id: "evt_1abc", tipo: "invoice.paid", objeto: { id: "in_1" } });
  });

  it("inválida: segredo errado, corpo adulterado, cabeçalho ausente", () => {
    expect(eventoVerificado(corpo, assinar(corpo, T, "whsec_outro"), SEGREDO, AGORA)).toBeNull();
    expect(eventoVerificado(corpo.replace("in_1", "in_2"), assinar(corpo), SEGREDO, AGORA)).toBeNull();
    expect(eventoVerificado(corpo, null, SEGREDO, AGORA)).toBeNull();
    expect(eventoVerificado(corpo, assinar(corpo), "", AGORA)).toBeNull();
  });

  it("fora da janela de 300 s, nos dois sentidos", () => {
    expect(eventoVerificado(corpo, assinar(corpo, T - 301), SEGREDO, AGORA)).toBeNull();
    expect(eventoVerificado(corpo, assinar(corpo, T + 301), SEGREDO, AGORA)).toBeNull();
    expect(eventoVerificado(corpo, assinar(corpo, T - 299), SEGREDO, AGORA)).not.toBeNull();
  });

  it("repetida: o mesmo evento verifica de novo e chega ao aplicar com o MESMO event_id (a idempotência é do banco)", async () => {
    const aplicar = vi.fn(async () => ({ resultado: "repetido", organization_id: null }));
    const deps: DependenciasDoWebhook = { modo: "teste", lerAssinatura: vi.fn(async () => ASSINATURA), aplicar };
    for (let i = 0; i < 2; i += 1) {
      const e = eventoVerificado(corpo, assinar(corpo), SEGREDO, AGORA)!;
      await processarEventoStripe(deps, e);
    }
    expect(aplicar.mock.calls.map((c) => (c as unknown[])[0])).toEqual(["evt_1abc", "evt_1abc"]);
  });
});

describe("processarEventoStripe: o que cada evento manda ao banco", () => {
  function deps(assinatura: AssinaturaDaStripe = ASSINATURA) {
    const aplicar = vi.fn(async () => ({ resultado: "aplicado", organization_id: ORG }));
    const lerAssinatura = vi.fn(async () => assinatura);
    return { d: { modo: "teste" as const, lerAssinatura, aplicar }, aplicar, lerAssinatura };
  }

  it("invoice.paid (formato dahlia): relê a assinatura e leva a fatura", async () => {
    const { d, aplicar, lerAssinatura } = deps();
    await processarEventoStripe(d, {
      id: "evt_2",
      tipo: "invoice.paid",
      objeto: { id: "in_9", customer: "cus_abc", amount_paid: 4900, currency: "usd", parent: { subscription_details: { subscription: "sub_123" } } },
    });
    expect(lerAssinatura).toHaveBeenCalledWith("sub_123");
    expect(aplicar).toHaveBeenCalledWith("evt_2", "invoice.paid", "teste", {
      organization_id: ORG,
      customer: "cus_abc",
      subscription: "sub_123",
      cancel_at_period_end: false,
      periodo_inicio: 1764763200,
      periodo_fim: 1767441600,
      plan_id: ASSINATURA.metadata!.plan_id,
      ciclo: "monthly",
      invoice_id: "in_9",
      valor_cents: 4900,
      moeda: "USD",
    });
  });

  it("customer do evento diferente do da assinatura relida: o customer vai vazio e o banco não casa", async () => {
    const { d, aplicar } = deps();
    await processarEventoStripe(d, {
      id: "evt_3", tipo: "invoice.payment_failed",
      objeto: { id: "in_9", customer: "cus_intruso", parent: { subscription_details: { subscription: "sub_123" } } },
    });
    expect((aplicar.mock.calls[0] as unknown[])[3]).toMatchObject({ customer: undefined });
  });

  it("subscription.updated com cancel_at preenchido conta como cancelar no fim", async () => {
    const { d, aplicar } = deps({ ...ASSINATURA, cancel_at: 1767441600 });
    await processarEventoStripe(d, { id: "evt_4", tipo: "customer.subscription.updated", objeto: { id: "sub_123" } });
    expect((aplicar.mock.calls[0] as unknown[])[3]).toMatchObject({ cancel_at_period_end: true, subscription: "sub_123" });
  });

  it("checkout em modo pagamento avulso e evento fora da lista não releem nada", async () => {
    const { d, aplicar, lerAssinatura } = deps();
    await processarEventoStripe(d, { id: "evt_5", tipo: "checkout.session.completed", objeto: { mode: "payment", customer: "cus_abc" } });
    await processarEventoStripe(d, { id: "evt_6", tipo: "charge.refunded", objeto: {} });
    expect(lerAssinatura).not.toHaveBeenCalled();
    expect(aplicar).toHaveBeenCalledWith("evt_6", "charge.refunded", "teste", {});
  });

  it("erro ao reler na Stripe propaga (a rota responde 500 e a Stripe reentrega), sem aplicar", async () => {
    const { d, aplicar } = deps();
    d.lerAssinatura.mockRejectedValueOnce(new Error("fora"));
    await expect(
      processarEventoStripe(d, { id: "evt_7", tipo: "customer.subscription.deleted", objeto: { id: "sub_123" } }),
    ).rejects.toThrow();
    expect(aplicar).not.toHaveBeenCalled();
  });
});

describe("configDaStripePlanos", () => {
  const base = { STRIPE_PLANOS_ENABLED: true, STRIPE_PLANOS_SECRET_KEY: "sk_test_0123456789ab", STRIPE_PLANOS_WEBHOOK_SECRET: "whsec_x" };
  it("desligada, sem chave ou com chave publicável: indisponível", () => {
    expect(configDaStripePlanos({ ...base, STRIPE_PLANOS_ENABLED: false })).toEqual({ habilitado: false, motivo: "desligada" });
    expect(configDaStripePlanos({ ...base, STRIPE_PLANOS_SECRET_KEY: " " })).toEqual({ habilitado: false, motivo: "sem_chave" });
    expect(configDaStripePlanos({ ...base, STRIPE_PLANOS_SECRET_KEY: "pk_test_0123456789ab" })).toEqual({ habilitado: false, motivo: "chave_invalida" });
  });
  it("ligada com sk_test: modo teste", () => {
    expect(configDaStripePlanos(base)).toMatchObject({ habilitado: true, modo: "teste" });
  });
});
