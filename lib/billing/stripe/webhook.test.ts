import { createHmac } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { configDaStripePlanos } from "./config";
import type { AssinaturaDaStripe, CobrancaDaStripe } from "./cliente";
import {
  avisarDesfecho,
  eventoVerificado,
  processarEventoStripe,
  reentregaPedida,
  type AvisosDoDesfecho,
  type DependenciasDoWebhook,
  type EventoDaStripe,
} from "./webhook";

const SEGREDO = "whsec_teste_0123456789";
const AGORA = new Date("2026-12-03T12:00:00Z");
const T = Math.floor(AGORA.getTime() / 1000);
const ORG = "11111111-1111-4111-8111-111111111111";

function assinar(corpo: string, t = T, segredo = SEGREDO): string {
  return `t=${t},v1=${createHmac("sha256", segredo).update(`${t}.${corpo}`).digest("hex")}`;
}

function evento(tipo: string, objeto: Record<string, unknown>, id = "evt_1abc", livemode: boolean | undefined = false): string {
  return JSON.stringify({ id, type: tipo, livemode, data: { object: objeto } });
}

/** Evento já verificado, em modo teste (livemode false) salvo quando dito. */
function ev(id: string, tipo: string, objeto: Record<string, unknown>, livemode: boolean | null = false): EventoDaStripe {
  return { id, tipo, livemode, objeto };
}

const COBRANCA: CobrancaDaStripe = {
  id: "ch_1",
  customer: "cus_abc",
  payment_intent: "pi_1",
  amount: 4900,
  amount_refunded: 4900,
  currency: "usd",
};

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
    expect(eventoVerificado(corpo, assinar(corpo), SEGREDO, AGORA)).toEqual({ id: "evt_1abc", tipo: "invoice.paid", livemode: false, objeto: { id: "in_1" } });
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
    const deps: DependenciasDoWebhook = {
      modo: "teste",
      lerAssinatura: vi.fn(async () => ASSINATURA),
      lerCobranca: vi.fn(async () => COBRANCA),
      faturaDoPagamento: vi.fn(async () => "in_9"),
      aplicar,
      cancelarAssinatura: vi.fn(async () => undefined),
    };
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
    const lerCobranca = vi.fn(async () => COBRANCA);
    const faturaDoPagamento = vi.fn(async (): Promise<string | null> => "in_9");
    const cancelarAssinatura = vi.fn(async (_id: string) => undefined);
    return {
      d: { modo: "teste" as const, lerAssinatura, lerCobranca, faturaDoPagamento, aplicar, cancelarAssinatura },
      aplicar,
      lerAssinatura,
      lerCobranca,
      faturaDoPagamento,
      cancelarAssinatura,
    };
  }

  it("charge.refunded: relê a cobrança, acha a fatura pelo PaymentIntent e manda o total reembolsado, sem organização", async () => {
    const { d, aplicar, lerCobranca, faturaDoPagamento, lerAssinatura } = deps();
    await processarEventoStripe(d, ev("evt_r1", "charge.refunded", { id: "ch_1", amount_refunded: 1, customer: "cus_forjado" }));
    expect(lerCobranca).toHaveBeenCalledWith("ch_1");
    expect(faturaDoPagamento).toHaveBeenCalledWith("pi_1");
    expect(lerAssinatura).not.toHaveBeenCalled();
    expect(aplicar).toHaveBeenCalledWith("evt_r1", "charge.refunded", "teste", {
      livemode: false,
      customer: "cus_abc",
      moeda: "USD",
      invoice_id: "in_9",
      valor_reembolsado_cents: 4900,
    });
  });

  it("charge.dispute.created: relê a cobrança da disputa e manda o valor contestado", async () => {
    const { d, aplicar, lerCobranca } = deps();
    await processarEventoStripe(d, ev("evt_d1", "charge.dispute.created", { id: "du_1", charge: "ch_1", amount: 4900, currency: "usd" }));
    expect(lerCobranca).toHaveBeenCalledWith("ch_1");
    expect(aplicar).toHaveBeenCalledWith("evt_d1", "charge.dispute.created", "teste", {
      livemode: false,
      customer: "cus_abc",
      moeda: "USD",
      invoice_id: "in_9",
      valor_em_disputa_cents: 4900,
    });
  });

  it("charge.refunded com ponteiro py_ (pagamento não-cartão): relê a cobrança pelo py_", async () => {
    const { d, aplicar, lerCobranca } = deps();
    await processarEventoStripe(d, ev("evt_r3", "charge.refunded", { id: "py_1abc" }));
    expect(lerCobranca).toHaveBeenCalledWith("py_1abc");
    expect((aplicar.mock.calls[0] as unknown[])[3]).toMatchObject({ invoice_id: "in_9", valor_reembolsado_cents: 4900 });
  });

  it("charge.refunded com ponteiro fora de ch_/py_: não relê nada e vai sem invoice_id", async () => {
    const { d, aplicar, lerCobranca } = deps();
    await processarEventoStripe(d, ev("evt_r4", "charge.refunded", { id: "pi_1abc" }));
    expect(lerCobranca).not.toHaveBeenCalled();
    expect((aplicar.mock.calls[0] as unknown[])[3]).not.toHaveProperty("invoice_id");
  });

  it("cobrança que não é de fatura: vai sem invoice_id (o banco grava sem_vinculo)", async () => {
    const { d, aplicar, faturaDoPagamento } = deps();
    faturaDoPagamento.mockResolvedValueOnce(null);
    await processarEventoStripe(d, ev("evt_r2", "charge.refunded", { id: "ch_1" }));
    expect((aplicar.mock.calls[0] as unknown[])[3]).not.toHaveProperty("invoice_id");
  });

  it("invoice.paid (formato dahlia): relê a assinatura e leva a fatura", async () => {
    const { d, aplicar, lerAssinatura } = deps();
    await processarEventoStripe(
      d,
      ev("evt_2", "invoice.paid", {
        id: "in_9",
        customer: "cus_abc",
        amount_paid: 4900,
        currency: "usd",
        billing_reason: "subscription_cycle",
        parent: { subscription_details: { subscription: "sub_123" } },
      }),
    );
    expect(lerAssinatura).toHaveBeenCalledWith("sub_123");
    expect(aplicar).toHaveBeenCalledWith("evt_2", "invoice.paid", "teste", {
      livemode: false,
      status_assinatura: "active",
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
      motivo_da_fatura: "subscription_cycle",
    });
  });

  describe("invoice.paid com cupom (migration 1190)", () => {
    const fatura = (extra: Record<string, unknown>) =>
      ev("evt_c1", "invoice.paid", {
        id: "in_c1",
        customer: "cus_abc",
        currency: "usd",
        billing_reason: "subscription_create",
        parent: { subscription_details: { subscription: "sub_123" } },
        ...extra,
      });

    it("cupom de 95%: leva o pago, o bruto (sem imposto + descontos) e a soma dos descontos", async () => {
      const { d, aplicar } = deps();
      await processarEventoStripe(
        d,
        fatura({ amount_paid: 245, total_excluding_tax: 245, total_discount_amounts: [{ amount: 4655, discount: "di_1" }] }),
      );
      expect((aplicar.mock.calls[0] as unknown[])[3]).toMatchObject({
        valor_cents: 245,
        valor_bruto_cents: 4900,
        desconto_cents: 4655,
        motivo_da_fatura: "subscription_create",
      });
    });

    it("cupom de 100%: pago zero, bruto no preço", async () => {
      const { d, aplicar } = deps();
      await processarEventoStripe(d, fatura({ amount_paid: 0, total_excluding_tax: 0, total_discount_amounts: [{ amount: 4900 }] }));
      expect((aplicar.mock.calls[0] as unknown[])[3]).toMatchObject({ valor_cents: 0, valor_bruto_cents: 4900, desconto_cents: 4900 });
    });

    it("vários descontos somam; o pago diferente do total sem imposto vai como veio (o banco recusa o desconto)", async () => {
      const { d, aplicar } = deps();
      await processarEventoStripe(
        d,
        fatura({ amount_paid: 100, total_excluding_tax: 900, total_discount_amounts: [{ amount: 3000 }, { amount: 1000 }] }),
      );
      expect((aplicar.mock.calls[0] as unknown[])[3]).toMatchObject({ valor_cents: 100, valor_bruto_cents: 4900, desconto_cents: 4000 });
    });

    it("sem desconto (lista vazia, ausente ou sem total sem imposto): não manda os campos novos", async () => {
      for (const extra of [
        { amount_paid: 4900, total_excluding_tax: 4900, total_discount_amounts: [] },
        { amount_paid: 4900 },
        { amount_paid: 245, total_discount_amounts: [{ amount: 4655 }] },
        { amount_paid: 245, total_excluding_tax: 245, total_discount_amounts: "lixo" },
      ]) {
        const { d, aplicar } = deps();
        await processarEventoStripe(d, fatura(extra));
        const dados = (aplicar.mock.calls[0] as unknown[])[3];
        // A fatura continua legível: o pago e a assinatura seguem indo.
        expect(dados).toMatchObject({ invoice_id: "in_c1", subscription: "sub_123" });
        expect(dados).not.toHaveProperty("valor_bruto_cents");
        expect(dados).not.toHaveProperty("desconto_cents");
      }
    });
  });

  it("invoice.paid sem billing_reason: não manda motivo_da_fatura (o banco trata como compra)", async () => {
    const { d, aplicar } = deps();
    await processarEventoStripe(
      d,
      ev("evt_2b", "invoice.paid", { id: "in_9", customer: "cus_abc", amount_paid: 4900, currency: "usd", parent: { subscription_details: { subscription: "sub_123" } } }),
    );
    expect((aplicar.mock.calls[0] as unknown[])[3]).not.toHaveProperty("motivo_da_fatura");
  });

  it("customer do evento diferente do da assinatura relida: o customer vai vazio e o banco não casa", async () => {
    const { d, aplicar } = deps();
    await processarEventoStripe(
      d,
      ev("evt_3", "invoice.payment_failed", { id: "in_9", customer: "cus_intruso", parent: { subscription_details: { subscription: "sub_123" } } }),
    );
    expect((aplicar.mock.calls[0] as unknown[])[3]).toMatchObject({ customer: undefined });
  });

  it("subscription.updated com cancel_at preenchido conta como cancelar no fim", async () => {
    const { d, aplicar } = deps({ ...ASSINATURA, cancel_at: 1767441600 });
    await processarEventoStripe(d, ev("evt_4", "customer.subscription.updated", { id: "sub_123" }));
    expect((aplicar.mock.calls[0] as unknown[])[3]).toMatchObject({ cancel_at_period_end: true, subscription: "sub_123" });
  });

  it("checkout em modo pagamento avulso e evento fora da lista não releem nada", async () => {
    const { d, aplicar, lerAssinatura } = deps();
    await processarEventoStripe(d, ev("evt_5", "checkout.session.completed", { mode: "payment", customer: "cus_abc" }));
    await processarEventoStripe(d, ev("evt_6", "charge.refunded", {}));
    expect(lerAssinatura).not.toHaveBeenCalled();
    expect(aplicar).toHaveBeenCalledWith("evt_6", "charge.refunded", "teste", { livemode: false });
  });

  it("charge.dispute.closed: relê a cobrança e manda o valor e o desfecho da disputa", async () => {
    const { d, aplicar, lerCobranca } = deps();
    await processarEventoStripe(d, ev("evt_dc1", "charge.dispute.closed", { id: "du_1", charge: "ch_1", amount: 4900, currency: "usd", status: "lost" }));
    expect(lerCobranca).toHaveBeenCalledWith("ch_1");
    expect(aplicar).toHaveBeenCalledWith("evt_dc1", "charge.dispute.closed", "teste", {
      livemode: false,
      customer: "cus_abc",
      moeda: "USD",
      invoice_id: "in_9",
      valor_em_disputa_cents: 4900,
      status_da_disputa: "lost",
    });
  });

  it("estorno que cortou: cancela na Stripe a assinatura que o BANCO devolveu, nunca uma do corpo", async () => {
    const { d, aplicar, cancelarAssinatura } = deps();
    aplicar.mockResolvedValueOnce({
      resultado: "aplicado",
      organization_id: ORG,
      alarme: "estorno_confirmado",
      corte: "estorno_cortou_acesso",
      cancelar_assinatura: "sub_docontrato",
    } as never);
    const r = await processarEventoStripe(d, ev("evt_c1", "charge.refunded", { id: "ch_1", subscription: "sub_forjada" }));
    expect(cancelarAssinatura).toHaveBeenCalledTimes(1);
    expect(cancelarAssinatura).toHaveBeenCalledWith("sub_docontrato");
    expect(r).toMatchObject({ corte: "estorno_cortou_acesso", cancelamento: "feito" });
    expect(reentregaPedida(r)).toBeNull();
  });

  it("sem pedido de cancelamento (período antigo, parcial, disputa ganha): não chama a Stripe", async () => {
    const { d, aplicar, cancelarAssinatura } = deps();
    aplicar.mockResolvedValueOnce({ resultado: "aplicado", organization_id: ORG, alarme: "estorno_confirmado", corte: "estorno_de_periodo_antigo", cancelar_assinatura: null } as never);
    const r = await processarEventoStripe(d, ev("evt_c2", "charge.refunded", { id: "ch_1" }));
    expect(cancelarAssinatura).not.toHaveBeenCalled();
    expect(r.cancelamento).toBeUndefined();
  });

  it("cancelamento recusado mas a assinatura relida já está canceled: conta como feito", async () => {
    const { d, aplicar, cancelarAssinatura, lerAssinatura } = deps({ ...ASSINATURA, status: "canceled" });
    aplicar.mockResolvedValueOnce({ resultado: "aplicado", organization_id: ORG, cancelar_assinatura: "sub_123", corte: "estorno_cortou_acesso" } as never);
    cancelarAssinatura.mockRejectedValueOnce(new Error("resource_missing"));
    const r = await processarEventoStripe(d, ev("evt_c3", "charge.dispute.closed", { id: "du_1", charge: "ch_1", status: "lost" }));
    expect(lerAssinatura).toHaveBeenCalledWith("sub_123");
    expect(r.cancelamento).toBe("feito");
    expect(reentregaPedida(r)).toBeNull();
  });

  it("cancelamento falhou e a assinatura segue ativa: desfecho falhou e a rota pede reentrega (503); a reentrega (repetido) tenta de novo", async () => {
    const { d, aplicar, cancelarAssinatura } = deps();
    aplicar.mockResolvedValueOnce({ resultado: "aplicado", organization_id: ORG, cancelar_assinatura: "sub_123", corte: "estorno_cortou_acesso" } as never);
    cancelarAssinatura.mockRejectedValueOnce(new Error("fora"));
    const r = await processarEventoStripe(d, ev("evt_c4", "charge.refunded", { id: "ch_1" }));
    expect(r.cancelamento).toBe("falhou");
    expect(reentregaPedida(r)).toMatchObject({ status: 503, code: "upstream_unavailable" });

    aplicar.mockResolvedValueOnce({ resultado: "repetido", organization_id: null, cancelar_assinatura: "sub_123" } as never);
    const de_novo = await processarEventoStripe(d, ev("evt_c4", "charge.refunded", { id: "ch_1" }));
    expect(cancelarAssinatura).toHaveBeenCalledTimes(2);
    expect(de_novo).toMatchObject({ resultado: "repetido", cancelamento: "feito" });
    expect(reentregaPedida(de_novo)).toBeNull();
  });

  it("assinatura devolvida fora do formato sub_: não chama a Stripe e conta como falhou", async () => {
    const { d, aplicar, cancelarAssinatura } = deps();
    aplicar.mockResolvedValueOnce({ resultado: "aplicado", organization_id: ORG, cancelar_assinatura: "cus_abc" } as never);
    const r = await processarEventoStripe(d, ev("evt_c5", "charge.refunded", { id: "ch_1" }));
    expect(cancelarAssinatura).not.toHaveBeenCalled();
    expect(r.cancelamento).toBe("falhou");
  });

  it("disputa com objeto ilegível: vai sem cobrança (o banco grava sem_vinculo) e o desfecho marca disputa_ilegivel", async () => {
    const { d, aplicar, lerCobranca } = deps();
    aplicar.mockResolvedValueOnce({ resultado: "sem_vinculo", organization_id: null } as never);
    const r = await processarEventoStripe(d, ev("evt_di1", "charge.dispute.closed", { id: "du_1", charge: "cus_naoecobranca", status: "lost" }));
    expect(lerCobranca).not.toHaveBeenCalled();
    expect(aplicar).toHaveBeenCalledWith("evt_di1", "charge.dispute.closed", "teste", { livemode: false });
    expect(r).toMatchObject({ resultado: "sem_vinculo", disputa_ilegivel: true });
    // Disputa legível e reembolso não marcam.
    const legivel = await processarEventoStripe(d, ev("evt_di2", "charge.dispute.created", { id: "du_2", charge: "ch_1", amount: 4900 }));
    expect(legivel.disputa_ilegivel).toBeUndefined();
    const reembolso = await processarEventoStripe(d, ev("evt_di3", "charge.refunded", { id: "nao_e_ch" }));
    expect(reembolso.disputa_ilegivel).toBeUndefined();
  });

  it("erro ao reler na Stripe propaga (a rota responde 500 e a Stripe reentrega), sem aplicar", async () => {
    const { d, aplicar } = deps();
    d.lerAssinatura.mockRejectedValueOnce(new Error("fora"));
    await expect(
      processarEventoStripe(d, ev("evt_7", "customer.subscription.deleted", { id: "sub_123" })),
    ).rejects.toThrow();
    expect(aplicar).not.toHaveBeenCalled();
  });
});

describe("livemode do evento x modo da chave (achado 3)", () => {
  function deps(modo: "teste" | "producao") {
    const aplicar = vi.fn(async () => ({ resultado: "ignorado", organization_id: null, motivo: "livemode_divergente" }));
    const lerAssinatura = vi.fn(async () => ASSINATURA);
    return {
      d: { modo, lerAssinatura, lerCobranca: vi.fn(async () => COBRANCA), faturaDoPagamento: vi.fn(async () => null), aplicar, cancelarAssinatura: vi.fn(async () => undefined) },
      aplicar,
      lerAssinatura,
    };
  }
  const fatura = { id: "in_9", customer: "cus_abc", amount_paid: 4900, currency: "usd", parent: { subscription_details: { subscription: "sub_123" } } };

  it("evento de produção com chave de teste: recusado sem reler nem chegar ao banco (sem recibo, a Stripe reentrega)", async () => {
    const { d, aplicar, lerAssinatura } = deps("teste");
    const r = await processarEventoStripe(d, ev("evt_l1", "invoice.paid", fatura, true));
    expect(lerAssinatura).not.toHaveBeenCalled();
    expect(aplicar).not.toHaveBeenCalled();
    expect(r).toEqual({ resultado: "recusado", organization_id: null, motivo: "livemode_divergente" });
  });

  it("evento de teste com chave de produção (sk_live): idem, nada é relido nem gravado", async () => {
    const { d, aplicar, lerAssinatura } = deps("producao");
    const r = await processarEventoStripe(d, ev("evt_l2", "checkout.session.completed", { mode: "subscription", subscription: "sub_123", customer: "cus_abc" }, false));
    expect(lerAssinatura).not.toHaveBeenCalled();
    expect(aplicar).not.toHaveBeenCalled();
    expect(r.resultado).toBe("recusado");
  });

  it("evento sem livemode conta como divergente", async () => {
    const { d, aplicar, lerAssinatura } = deps("producao");
    const corpo = JSON.stringify({ id: "evt_l3", type: "invoice.paid", data: { object: fatura } });
    const e = eventoVerificado(corpo, assinar(corpo), SEGREDO, AGORA)!;
    expect(e.livemode).toBeNull();
    expect((await processarEventoStripe(d, e)).resultado).toBe("recusado");
    expect(lerAssinatura).not.toHaveBeenCalled();
    expect(aplicar).not.toHaveBeenCalled();
  });

  it("livemode true com chave de produção segue o caminho normal (relê e manda os dados)", async () => {
    const { d, aplicar, lerAssinatura } = deps("producao");
    await processarEventoStripe(d, ev("evt_l4", "invoice.paid", fatura, true));
    expect(lerAssinatura).toHaveBeenCalledWith("sub_123");
    expect((aplicar.mock.calls[0] as unknown[])[3]).toMatchObject({ livemode: true, subscription: "sub_123", invoice_id: "in_9" });
  });
});

describe("invoice.paid de assinatura encerrada na Stripe (achado 5)", () => {
  it.each(["canceled", "incomplete_expired"])("status %s vai ao banco com a fatura, para o banco ignorar com motivo", async (status) => {
    const aplicar = vi.fn(async () => ({ resultado: "ignorado", organization_id: ORG, motivo: "assinatura_encerrada_na_stripe" }));
    const d = {
      modo: "teste" as const,
      lerAssinatura: vi.fn(async () => ({ ...ASSINATURA, status })),
      lerCobranca: vi.fn(async () => COBRANCA),
      faturaDoPagamento: vi.fn(async () => null),
      aplicar,
      cancelarAssinatura: vi.fn(async () => undefined),
    };
    await processarEventoStripe(
      d,
      ev("evt_s1", "invoice.paid", { id: "in_9", customer: "cus_abc", amount_paid: 4900, currency: "usd", parent: { subscription_details: { subscription: "sub_123" } } }),
    );
    expect((aplicar.mock.calls[0] as unknown[])[3]).toMatchObject({ status_assinatura: status, invoice_id: "in_9", subscription: "sub_123" });
  });

  function depsEncerrada() {
    return {
      modo: "teste" as const,
      lerAssinatura: vi.fn(async () => ({ ...ASSINATURA, status: "canceled" })),
      lerCobranca: vi.fn(async () => COBRANCA),
      faturaDoPagamento: vi.fn(async () => null),
      aplicar: vi.fn(async () => ({ resultado: "ignorado", organization_id: ORG, motivo: "assinatura_encerrada_na_stripe" })),
      cancelarAssinatura: vi.fn(async () => undefined),
    };
  }
  const faturaDe = (amount_paid: number) => ({
    id: "in_9",
    customer: "cus_abc",
    amount_paid,
    currency: "usd",
    parent: { subscription_details: { subscription: "sub_123" } },
  });

  it("houve cobrança (amount_paid > 0): o desfecho ignorado ganha o alarme cobranca_em_assinatura_encerrada com o valor", async () => {
    const r = await processarEventoStripe(depsEncerrada(), ev("evt_s2", "invoice.paid", faturaDe(4900)));
    expect(r).toMatchObject({
      resultado: "ignorado",
      motivo: "assinatura_encerrada_na_stripe",
      alarme: "cobranca_em_assinatura_encerrada",
      valor_cents: 4900,
    });
  });

  it("fatura zerada (amount_paid 0): ignorado sem alarme", async () => {
    const r = await processarEventoStripe(depsEncerrada(), ev("evt_s3", "invoice.paid", faturaDe(0)));
    expect(r.alarme ?? null).toBeNull();
  });

  it("o alarme vai ao Sentry (error) e à auditoria própria, além do ignorado", async () => {
    const capturar = vi.fn<AvisosDoDesfecho["capturar"]>();
    const auditar = vi.fn<AvisosDoDesfecho["auditar"]>(async () => undefined);
    const r = await processarEventoStripe(depsEncerrada(), ev("evt_s4", "invoice.paid", faturaDe(4900)));
    await avisarDesfecho({ capturar, auditar }, { id: "evt_s4", tipo: "invoice.paid" }, r);
    expect(capturar).toHaveBeenCalledTimes(1);
    expect(capturar.mock.calls[0]![1]).toMatchObject({ level: "error", tags: { alarme: "cobranca_em_assinatura_encerrada" }, extra: { organization_id: ORG } });
    expect(auditar.mock.calls.map((c) => c[0].action)).toEqual(["billing.stripe_event_ignored", "billing.stripe_cobranca_em_assinatura_encerrada"]);
    expect(auditar.mock.calls[1]![0].metadata).toMatchObject({ valor_cents: 4900, alarme: "cobranca_em_assinatura_encerrada" });
  });
});

describe("avisarDesfecho: o que pede gente vai ao Sentry e à auditoria (achado 2)", () => {
  function avisos() {
    const capturar = vi.fn<AvisosDoDesfecho["capturar"]>();
    const auditar = vi.fn<AvisosDoDesfecho["auditar"]>(async () => undefined);
    return { a: { capturar, auditar }, capturar, auditar };
  }
  const e = { id: "evt_d1", tipo: "invoice.paid" };

  it("divergente com assinatura_duplicada: captureMessage no Sentry (nível error) e auditoria própria", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, e, { resultado: "divergente", organization_id: ORG, alarme: "assinatura_duplicada" });
    expect(capturar).toHaveBeenCalledTimes(1);
    expect(capturar.mock.calls[0]![0]).toContain("assinatura_duplicada");
    expect(capturar.mock.calls[0]![1]).toMatchObject({ level: "error", tags: { alarme: "assinatura_duplicada" }, extra: { organization_id: ORG, event_id: "evt_d1" } });
    expect(auditar).toHaveBeenCalledWith({
      action: "billing.stripe_assinatura_duplicada",
      organizationId: ORG,
      metadata: { tipo: "invoice.paid", event_id: "evt_d1", resultado: "divergente", alarme: "assinatura_duplicada" },
    });
  });

  it("recusado por livemode divergente: auditado e no Sentry (aviso), para alguém corrigir a chave", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, e, { resultado: "recusado", organization_id: null, motivo: "livemode_divergente" });
    expect(capturar).toHaveBeenCalledTimes(1);
    expect(capturar.mock.calls[0]![1]).toMatchObject({ level: "warning", tags: { motivo: "livemode_divergente" } });
    expect(auditar).toHaveBeenCalledWith({
      action: "billing.stripe_event_ignored",
      organizationId: null,
      metadata: { tipo: "invoice.paid", event_id: "evt_d1", motivo: "livemode_divergente" },
    });
  });

  it("reembolso antes do pagamento da fatura: Sentry (aviso), sem auditoria, e a rota pede reentrega (503)", async () => {
    const { a, capturar, auditar } = avisos();
    const r = { resultado: "pagamento_ainda_nao_gravado", organization_id: ORG, valor_cents: 4900 };
    await avisarDesfecho(a, { id: "evt_r9", tipo: "charge.refunded" }, r);
    expect(capturar).toHaveBeenCalledTimes(1);
    expect(capturar.mock.calls[0]![0]).toContain("pagamento_ainda_nao_gravado");
    expect(capturar.mock.calls[0]![1]).toMatchObject({
      level: "warning",
      tags: { resultado: "pagamento_ainda_nao_gravado" },
      extra: { event_id: "evt_r9", organization_id: ORG, valor_cents: 4900 },
    });
    expect(auditar).not.toHaveBeenCalled();
    expect(reentregaPedida(r)).toEqual({ status: 503, code: "upstream_unavailable", mensagem: expect.any(String) });
  });

  it("reentregaPedida: recusado continua 409; aplicado, sem_vinculo, ignorado e repetido respondem 2xx", () => {
    expect(reentregaPedida({ resultado: "recusado" })).toMatchObject({ status: 409, code: "state_conflict" });
    for (const resultado of ["aplicado", "ja_aplicado", "sem_vinculo", "ignorado", "divergente", "repetido"]) {
      expect(reentregaPedida({ resultado })).toBeNull();
    }
  });

  it("ignorado com motivo (assinatura encerrada): auditado, sem Sentry", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, e, { resultado: "ignorado", organization_id: ORG, motivo: "assinatura_encerrada_na_stripe" });
    expect(capturar).not.toHaveBeenCalled();
    expect(auditar.mock.calls[0]![0]).toMatchObject({ action: "billing.stripe_event_ignored", metadata: { motivo: "assinatura_encerrada_na_stripe" } });
  });

  it("troca de plano com período vigente (Stripe por cima do Pix anual): Sentry e auditoria própria", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, e, { resultado: "divergente", organization_id: ORG, alarme: "troca_de_plano_com_periodo_vigente" });
    expect(capturar).toHaveBeenCalledTimes(1);
    expect(capturar.mock.calls[0]![1]).toMatchObject({ level: "error", tags: { alarme: "troca_de_plano_com_periodo_vigente" } });
    expect(auditar.mock.calls[0]![0]).toMatchObject({ action: "billing.stripe_troca_de_plano_recusada", organizationId: ORG });
  });

  it("renovação aplicada com o plano do contrato (metadata diverge): aplicado auditado, Sentry warning e auditoria própria", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, e, { resultado: "aplicado", organization_id: ORG, alarme: "plano_do_metadata_diverge_do_contrato" });
    expect(capturar).toHaveBeenCalledTimes(1);
    expect(capturar.mock.calls[0]![1]).toMatchObject({ level: "warning", tags: { alarme: "plano_do_metadata_diverge_do_contrato" } });
    expect(auditar.mock.calls.map((c) => c[0].action)).toEqual(["billing.stripe_event_applied", "billing.stripe_plano_do_metadata_diverge"]);
  });

  it("renovação abaixo do preço em USD do ciclo: Sentry error e auditoria própria, sem auditar aplicado", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, e, { resultado: "divergente", organization_id: ORG, alarme: "renovacao_valor_abaixo_do_ciclo" });
    expect(capturar).toHaveBeenCalledTimes(1);
    expect(capturar.mock.calls[0]![1]).toMatchObject({ level: "error", tags: { alarme: "renovacao_valor_abaixo_do_ciclo" } });
    expect(auditar.mock.calls.map((c) => c[0].action)).toEqual(["billing.stripe_renovacao_abaixo_do_ciclo"]);
  });

  it("reembolso total: Sentry error e auditoria própria com o valor; parcial: warning", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, e, { resultado: "aplicado", organization_id: ORG, alarme: "estorno_confirmado", valor_cents: 4900 });
    expect(capturar.mock.calls[0]![1]).toMatchObject({ level: "error", tags: { alarme: "estorno_confirmado" } });
    expect(auditar.mock.calls.map((c) => c[0].action)).toEqual(["billing.stripe_event_applied", "billing.stripe_reembolso_total"]);
    expect(auditar.mock.calls[1]![0]).toMatchObject({ metadata: { valor_cents: 4900 } });
    const p = avisos();
    await avisarDesfecho(p.a, e, { resultado: "aplicado", organization_id: ORG, alarme: "parcialmente_estornado", valor_cents: 1000 });
    expect(p.capturar.mock.calls[0]![1]).toMatchObject({ level: "warning" });
    expect(p.auditar.mock.calls.map((c) => c[0].action)).toEqual(["billing.stripe_event_applied", "billing.stripe_reembolso_parcial"]);
  });

  it("disputa aberta e compra abaixo do preço: Sentry error e auditoria própria", async () => {
    const { a, auditar } = avisos();
    await avisarDesfecho(a, e, { resultado: "aplicado", organization_id: ORG, alarme: "disputa_aberta", valor_cents: 4900 });
    await avisarDesfecho(a, e, { resultado: "divergente", organization_id: ORG, alarme: "compra_valor_abaixo_do_preco" });
    expect(auditar.mock.calls.map((c) => c[0].action)).toEqual([
      "billing.stripe_event_applied",
      "billing.stripe_disputa_aberta",
      "billing.stripe_compra_abaixo_do_preco",
    ]);
  });

  it("corte do estorno total: auditoria billing.stripe_corte_por_estorno com o corte e o cancelamento", async () => {
    const { a, auditar } = avisos();
    await avisarDesfecho(a, { id: "evt_x1", tipo: "charge.refunded" }, {
      resultado: "aplicado",
      organization_id: ORG,
      alarme: "estorno_confirmado",
      valor_cents: 4900,
      corte: "estorno_cortou_acesso",
      cancelar_assinatura: "sub_123",
      cancelamento: "feito",
    });
    expect(auditar.mock.calls.map((c) => c[0].action)).toEqual([
      "billing.stripe_event_applied",
      "billing.stripe_reembolso_total",
      "billing.stripe_corte_por_estorno",
    ]);
    expect(auditar.mock.calls[2]![0]).toMatchObject({
      organizationId: ORG,
      metadata: { corte: "estorno_cortou_acesso", motivo: "estorno_total", cancelamento_na_stripe_pedido: true, cancelamento_na_stripe: "feito", valor_cents: 4900 },
    });
  });

  it("disputa perdida: Sentry error, auditoria billing.stripe_disputa_perdida e a do corte", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, { id: "evt_x2", tipo: "charge.dispute.closed" }, {
      resultado: "aplicado",
      organization_id: ORG,
      alarme: "disputa_perdida",
      corte: "estorno_cortou_acesso",
      cancelar_assinatura: "sub_123",
      cancelamento: "feito",
    });
    expect(capturar.mock.calls[0]![1]).toMatchObject({ level: "error", tags: { alarme: "disputa_perdida" } });
    expect(auditar.mock.calls.map((c) => c[0].action)).toEqual([
      "billing.stripe_event_applied",
      "billing.stripe_disputa_perdida",
      "billing.stripe_corte_por_estorno",
    ]);
    expect(auditar.mock.calls[2]![0]).toMatchObject({ metadata: { motivo: "disputa_perdida" } });
  });

  it("disputa ganha: só o aviso informativo e o aplicado, sem auditoria de corte nem de disputa", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, { id: "evt_x3", tipo: "charge.dispute.closed" }, { resultado: "aplicado", organization_id: ORG, alarme: "disputa_ganha" });
    expect(capturar).toHaveBeenCalledTimes(1);
    expect(capturar.mock.calls[0]![1]).toMatchObject({ level: "info", tags: { alarme: "disputa_ganha" } });
    expect(auditar.mock.calls.map((c) => c[0].action)).toEqual(["billing.stripe_event_applied"]);
  });

  it("estorno de pagamento antigo: aviso no Sentry, sem auditoria de corte; corte que falhou: error", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, { id: "evt_x4", tipo: "charge.refunded" }, { resultado: "aplicado", organization_id: ORG, corte: "estorno_de_periodo_antigo" });
    expect(capturar.mock.calls[0]![1]).toMatchObject({ level: "warning", tags: { corte: "estorno_de_periodo_antigo" } });
    expect(auditar.mock.calls.map((c) => c[0].action)).toEqual(["billing.stripe_event_applied"]);
    const f = avisos();
    await avisarDesfecho(f.a, { id: "evt_x5", tipo: "charge.refunded" }, { resultado: "aplicado", organization_id: ORG, corte: "estorno_corte_falhou" });
    expect(f.capturar.mock.calls[0]![1]).toMatchObject({ level: "error", tags: { corte: "estorno_corte_falhou" } });
  });

  it("cancelamento na Stripe que falhou: Sentry error (a assinatura segue cobrando)", async () => {
    const { a, capturar } = avisos();
    await avisarDesfecho(a, { id: "evt_x6", tipo: "charge.refunded" }, { resultado: "repetido", organization_id: null, cancelar_assinatura: "sub_123", cancelamento: "falhou" });
    expect(capturar).toHaveBeenCalledTimes(1);
    expect(capturar.mock.calls[0]![0]).toContain("cancelamento_na_stripe_falhou");
    expect(capturar.mock.calls[0]![1]).toMatchObject({ level: "error" });
  });

  it("nova tentativa pela reentrega que cancelou na Stripe: auditoria billing.stripe_corte_por_estorno com a organização", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, { id: "evt_x7", tipo: "charge.refunded" }, { resultado: "repetido", organization_id: ORG, cancelar_assinatura: "sub_123", cancelamento: "feito" });
    expect(capturar).not.toHaveBeenCalled();
    expect(auditar).toHaveBeenCalledTimes(1);
    expect(auditar.mock.calls[0]![0]).toMatchObject({
      action: "billing.stripe_corte_por_estorno",
      organizationId: ORG,
      metadata: { origem: "reentrega", cancelamento_na_stripe: "feito", event_id: "evt_x7" },
    });
  });

  it("reembolso de fatura que não foi aplicada (fatura_nao_aplicada): ignorado auditado, Sentry warning, sem pedir reentrega", async () => {
    const { a, capturar, auditar } = avisos();
    const r = { resultado: "ignorado", organization_id: ORG, motivo: "fatura_nao_aplicada", valor_cents: 100 };
    await avisarDesfecho(a, { id: "evt_x8", tipo: "charge.refunded" }, r);
    expect(capturar).toHaveBeenCalledTimes(1);
    expect(capturar.mock.calls[0]![0]).toContain("fatura_nao_aplicada");
    expect(capturar.mock.calls[0]![1]).toMatchObject({ level: "warning", extra: { valor_cents: 100, organization_id: ORG } });
    expect(auditar.mock.calls[0]![0]).toMatchObject({ action: "billing.stripe_event_ignored", metadata: { motivo: "fatura_nao_aplicada" } });
    expect(reentregaPedida(r)).toBeNull();
  });

  it("disputa ilegível: Sentry warning (o sem_vinculo final não some calado)", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, { id: "evt_x9", tipo: "charge.dispute.closed" }, { resultado: "sem_vinculo", organization_id: null, disputa_ilegivel: true });
    expect(capturar).toHaveBeenCalledTimes(1);
    expect(capturar.mock.calls[0]![0]).toContain("disputa_ilegivel");
    expect(capturar.mock.calls[0]![1]).toMatchObject({ level: "warning" });
    expect(auditar).not.toHaveBeenCalled();
  });

  it("aplicado audita como antes; alarme comum (fatura sem valor) não vai ao Sentry; repetido não faz nada", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, e, { resultado: "aplicado", organization_id: ORG });
    await avisarDesfecho(a, e, { resultado: "ignorado", organization_id: ORG, alarme: "fatura_sem_valor_em_usd" });
    await avisarDesfecho(a, e, { resultado: "repetido", organization_id: null });
    expect(capturar).not.toHaveBeenCalled();
    expect(auditar).toHaveBeenCalledTimes(1);
    expect(auditar.mock.calls[0]![0]).toMatchObject({ action: "billing.stripe_event_applied", organizationId: ORG });
  });

  it("repetido com o alarme gravado no recibo: Sentry e auditoria de novo, com origem reentrega (o 1º aviso pode ter se perdido)", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, { id: "evt_r1", tipo: "charge.refunded" }, { resultado: "repetido", organization_id: ORG, alarme: "estorno_confirmado" });
    expect(capturar).toHaveBeenCalledTimes(1);
    expect(capturar.mock.calls[0]![0]).toContain("estorno_confirmado");
    expect(capturar.mock.calls[0]![1]).toMatchObject({
      level: "error",
      tags: { alarme: "estorno_confirmado" },
      extra: { event_id: "evt_r1", resultado: "repetido", organization_id: ORG, origem: "reentrega" },
    });
    expect(auditar).toHaveBeenCalledTimes(1);
    expect(auditar.mock.calls[0]![0]).toEqual({
      action: "billing.stripe_reembolso_total",
      organizationId: ORG,
      metadata: { tipo: "charge.refunded", event_id: "evt_r1", resultado: "repetido", alarme: "estorno_confirmado", origem: "reentrega" },
    });
  });

  it("repetido com alarme informativo: só o Sentry info de novo, com origem reentrega; sem alarme: nada", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, { id: "evt_r2", tipo: "charge.dispute.closed" }, { resultado: "repetido", organization_id: ORG, alarme: "disputa_ganha" });
    expect(capturar).toHaveBeenCalledTimes(1);
    expect(capturar.mock.calls[0]![1]).toMatchObject({ level: "info", extra: { origem: "reentrega" } });
    expect(auditar).not.toHaveBeenCalled();

    capturar.mockClear();
    await avisarDesfecho(a, { id: "evt_r3", tipo: "charge.refunded" }, { resultado: "repetido", organization_id: ORG, alarme: null });
    expect(capturar).not.toHaveBeenCalled();
    expect(auditar).not.toHaveBeenCalled();
  });

  it("o alarme do 1º processamento não leva origem reentrega", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, { id: "evt_r4", tipo: "charge.refunded" }, { resultado: "aplicado", organization_id: ORG, alarme: "estorno_confirmado" });
    expect(capturar.mock.calls[0]![1].extra).not.toHaveProperty("origem");
    const doAlarme = auditar.mock.calls.find((c) => c[0].action === "billing.stripe_reembolso_total");
    expect(doAlarme?.[0].metadata).not.toHaveProperty("origem");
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
