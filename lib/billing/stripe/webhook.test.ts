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
    return { d: { modo: "teste" as const, lerAssinatura, lerCobranca, faturaDoPagamento, aplicar }, aplicar, lerAssinatura, lerCobranca, faturaDoPagamento };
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
    return { d: { modo, lerAssinatura, lerCobranca: vi.fn(async () => COBRANCA), faturaDoPagamento: vi.fn(async () => null), aplicar }, aplicar, lerAssinatura };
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
    };
    await processarEventoStripe(
      d,
      ev("evt_s1", "invoice.paid", { id: "in_9", customer: "cus_abc", amount_paid: 4900, currency: "usd", parent: { subscription_details: { subscription: "sub_123" } } }),
    );
    expect((aplicar.mock.calls[0] as unknown[])[3]).toMatchObject({ status_assinatura: status, invoice_id: "in_9", subscription: "sub_123" });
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

  it("aplicado audita como antes; alarme comum (fatura sem valor) não vai ao Sentry; repetido não faz nada", async () => {
    const { a, capturar, auditar } = avisos();
    await avisarDesfecho(a, e, { resultado: "aplicado", organization_id: ORG });
    await avisarDesfecho(a, e, { resultado: "ignorado", organization_id: ORG, alarme: "fatura_sem_valor_em_usd" });
    await avisarDesfecho(a, e, { resultado: "repetido", organization_id: null });
    expect(capturar).not.toHaveBeenCalled();
    expect(auditar).toHaveBeenCalledTimes(1);
    expect(auditar.mock.calls[0]![0]).toMatchObject({ action: "billing.stripe_event_applied", organizationId: ORG });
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
