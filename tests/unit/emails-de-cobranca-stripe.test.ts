import { describe, expect, it, vi } from "vitest";

import type { MarcaDeSaida } from "@/lib/branding/saida";
import { processarEventoStripe, type DesfechoDoEvento, type EntradaDeAvisoStripe } from "@/lib/billing/stripe/webhook";
import type { EmailParaEnfileirar } from "@/lib/email/conta-e-cobranca/fila";
import { criarAvisosDeCobrancaStripeSobre } from "@/lib/email/conta-e-cobranca/gatilhos-de-cobranca-stripe";
import { montarEmailDeConta, type ContextoDoEmail } from "@/lib/email/conta-e-cobranca/montar";
import { formatarDinheiro, formatarReais } from "@/lib/email/templates/_layout-transacional";

import { clienteFalso, criarBancoFalso, type BancoFalso } from "./helpers/banco-de-emails-falso";

/**
 * Os e-mails de cobrança dos planos pela Stripe: o que cada evento APLICADO enfileira (os mesmos códigos do
 * Asaas), com que chave, e em dólar. O enfileiramento real é trocado por um espião (a borda); o conteúdo é
 * conferido montando a mensagem com a mesma `montarEmailDeConta` do envio. O último bloco prova a ligação com
 * `processarEventoStripe`: só `aplicado` avisa, e falha do aviso não muda o desfecho.
 */

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ORG = "0952b000-0000-4000-8000-00000000000b";
const MARCA: MarcaDeSaida = {
  nome: "HiperCRM",
  logoUrl: null,
  accent: "#0139B0",
  accentFg: "#ffffff",
  origens: { nome: "padrao", cor: "padrao" },
};
/** 00h de São Paulo de 09/01/2027: o último dia pago é 08/01. */
const FIM = "2027-01-09T03:00:00+00:00";
const AGORA = new Date("2027-01-08T16:00:00Z");

const pag = (extra: Record<string, unknown>) => ({
  organization_id: ORG,
  contract_id: "c-1",
  order_id: null,
  currency: "USD",
  status: "RECEIVED",
  paid_at: "2026-12-08T16:00:00+00:00",
  created_at: "2026-12-08T16:00:00+00:00",
  billing_period_start: "2026-12-08T16:00:00+00:00",
  billing_period_end: FIM,
  stripe_subscription_id: "sub_1",
  stripe_motivo_da_fatura: "subscription_create",
  estorna_pagamento_id: null,
  ...extra,
});

function mundo(pagamentos: Record<string, unknown>[], contrato: Record<string, unknown> = {}): BancoFalso {
  return criarBancoFalso({
    tabelas: {
      billing_plans: [{ id: "plano-pro", code: "pro", name: "Pro", grace_days: 7 }],
      billing_contracts: [
        {
          id: "c-1",
          organization_id: ORG,
          plan_id: "plano-pro",
          status: "ativa",
          cycle: "monthly",
          current_period_end: FIM,
          cancel_at_period_end: false,
          stripe_subscription_id: "sub_1",
          ...contrato,
        },
      ],
      billing_orders: [],
      billing_payments: pagamentos,
    },
  });
}

const COMPRA = pag({ id: "bp-1", stripe_invoice_id: "in_compra", gross_cents: 195 });
const RENOVACAO = pag({
  id: "bp-2",
  stripe_invoice_id: "in_ren",
  gross_cents: 195,
  stripe_motivo_da_fatura: "subscription_cycle",
});

function ctx(): ContextoDoEmail {
  const appUrl = "https://crm.exemplo.com";
  return {
    organizationId: ORG,
    empresa: "Acme",
    idioma: "pt-BR",
    marca: MARCA,
    appUrl,
    nome: "Ann",
    base: (url) => ({ marca: MARCA, idioma: "pt-BR", empresa: "Acme", url }),
  };
}

function cenario(banco: BancoFalso) {
  const enviadas: EmailParaEnfileirar[] = [];
  const avisos = criarAvisosDeCobrancaStripeSobre(clienteFalso(banco), {
    enfileirar: async (e) => {
      enviadas.push(e);
      return "enfileirado";
    },
    agora: () => AGORA,
  });
  const resumo = () => enviadas.map((e) => [e.emailId, e.chave]);
  const renderizar = (id: string) => {
    const e = enviadas.find((x) => x.emailId === id)!;
    return montarEmailDeConta(e.emailId, e.dados, ctx());
  };
  return { avisos, enviadas, resumo, renderizar };
}

const entrada = (extra: Partial<EntradaDeAvisoStripe>): EntradaDeAvisoStripe => ({
  tipo: "invoice.paid",
  resultado: "aplicado",
  organizationId: ORG,
  alarme: null,
  idDoPagamento: "bp-1",
  ...extra,
});

describe("dinheiro em dólar", () => {
  it("USD sai como US$ no formato pt-BR; BRL continua idêntico a formatarReais", () => {
    expect(formatarDinheiro(195, "USD")).toBe("US$ 1,95");
    expect(formatarDinheiro(104900, "USD")).toBe("US$ 1.049,00");
    expect(formatarDinheiro(104900)).toBe(formatarReais(104900));
    expect(formatarDinheiro(104900, "BRL")).toBe("R$ 1.049,00");
  });
});

describe("invoice.paid aplicado", () => {
  it("primeira compra: COB-02 (primeira compra, cartão) e COB-03 em US$", async () => {
    const c = cenario(mundo([COMPRA]));
    await c.avisos.aoAplicar(entrada({}));
    expect(c.resumo()).toEqual([
      ["COB-02", "fatura:in_compra"],
      ["COB-03", "pagamento:in_compra"],
    ]);
    expect(c.enviadas[0]!.dados).toMatchObject({ plano: "Pro", primeiraCompra: true, forma: { tipo: "cartao" } });
    const recibo = c.renderizar("COB-03");
    expect(recibo.text).toContain("US$ 1,95");
    expect(recibo.text).not.toMatch(/(^|[^U])R\$ 1,95/);
  });

  it("renovação: só o recibo, sem COB-02", async () => {
    const c = cenario(mundo([COMPRA, RENOVACAO]));
    await c.avisos.aoAplicar(entrada({ idDoPagamento: "bp-2" }));
    expect(c.resumo()).toEqual([["COB-03", "pagamento:in_ren"]]);
  });

  it("nova assinatura de quem já pagou antes: COB-02 sem primeira compra", async () => {
    const outra = pag({ id: "bp-3", stripe_invoice_id: "in_nova", gross_cents: 195, stripe_subscription_id: "sub_2" });
    const c = cenario(mundo([COMPRA, outra]));
    await c.avisos.aoAplicar(entrada({ idDoPagamento: "bp-3" }));
    expect(c.resumo()).toEqual([
      ["COB-02", "fatura:in_nova"],
      ["COB-03", "pagamento:in_nova"],
    ]);
    expect(c.enviadas[0]!.dados).toMatchObject({ primeiraCompra: false });
  });

  it("cupom de 100% (zerada): COB-02 sem recibo", async () => {
    const c = cenario(mundo([pag({ id: "bp-1", stripe_invoice_id: "in_zero", gross_cents: 0 })]));
    await c.avisos.aoAplicar(entrada({}));
    expect(c.resumo()).toEqual([["COB-02", "fatura:in_zero"]]);
  });

  it.each(["repetido", "ja_aplicado", "divergente", "ignorado", "recusado"])("%s não envia nada", async (resultado) => {
    const c = cenario(mundo([COMPRA]));
    await c.avisos.aoAplicar(entrada({ resultado }));
    expect(c.enviadas).toEqual([]);
  });
});

describe("invoice.payment_failed aplicado", () => {
  const falha = (extra: Partial<EntradaDeAvisoStripe> = {}) =>
    entrada({
      tipo: "invoice.payment_failed",
      idDoPagamento: null,
      fatura: { id: "in_falhou", valorDevidoCents: 195, moeda: "usd" },
      ...extra,
    });

  it("renovação que não passou: COB-05 em US$, acesso até o fim da carência, sem link", async () => {
    const c = cenario(mundo([COMPRA]));
    await c.avisos.aoAplicar(falha());
    expect(c.resumo()).toEqual([["COB-05", "pagamento:in_falhou"]]);
    expect(c.enviadas[0]!.dados).toMatchObject({ valor: 195, faturaUrl: null, moeda: "USD" });
    const email = c.renderizar("COB-05");
    expect(email.text).toContain("US$ 1,95");
    // fim 09/01 + 7 dias de carência = 16/01; o último dia de acesso é 15/01.
    expect(email.text).toContain("15/01/2027");
  });

  it("quem nunca pagou não recebe nada", async () => {
    const c = cenario(mundo([]));
    await c.avisos.aoAplicar(falha());
    expect(c.enviadas).toEqual([]);
  });

  it("pagamento adiantado (período longe do fim) não envia", async () => {
    const c = cenario(mundo([COMPRA], { current_period_end: "2027-02-09T03:00:00+00:00" }));
    await c.avisos.aoAplicar(falha());
    expect(c.enviadas).toEqual([]);
  });

  it("o conferidor suspendeu: COB-06 com a chave do cron", async () => {
    const c = cenario(mundo([COMPRA], { status: "suspensa" }));
    await c.avisos.aoAplicar(falha());
    expect(c.resumo()).toEqual([["COB-06", `suspensao:c-1:${FIM}`]]);
  });

  it("repetido não envia", async () => {
    const c = cenario(mundo([COMPRA]));
    await c.avisos.aoAplicar(falha({ resultado: "repetido" }));
    expect(c.enviadas).toEqual([]);
  });
});

describe("cancelamento e estorno", () => {
  it("subscription.updated com cancelar no fim: COB-07 com a chave do cancelamento pelo CRM", async () => {
    const c = cenario(mundo([COMPRA], { cancel_at_period_end: true }));
    await c.avisos.aoAplicar(entrada({ tipo: "customer.subscription.updated", idDoPagamento: null }));
    expect(c.resumo()).toEqual([["COB-07", `cancelamento:${ORG}:${FIM}`]]);
  });

  it("subscription.updated que desfaz o cancelamento não envia", async () => {
    const c = cenario(mundo([COMPRA]));
    await c.avisos.aoAplicar(entrada({ tipo: "customer.subscription.updated", idDoPagamento: null }));
    expect(c.enviadas).toEqual([]);
  });

  it("subscription.deleted com o período já vencido (a Stripe desistiu) não envia", async () => {
    const c = cenario(mundo([COMPRA], { cancel_at_period_end: true, current_period_end: "2027-01-01T03:00:00+00:00" }));
    await c.avisos.aoAplicar(entrada({ tipo: "customer.subscription.deleted", idDoPagamento: null }));
    expect(c.enviadas).toEqual([]);
  });

  it("charge.refunded com estorno_confirmado: COB-08 em US$; parcial não envia", async () => {
    const estorno = pag({
      id: "bp-est",
      stripe_invoice_id: null,
      status: "REFUNDED",
      gross_cents: 195,
      estorna_pagamento_id: "bp-1",
    });
    const c = cenario(mundo([COMPRA, estorno]));
    await c.avisos.aoAplicar(entrada({ tipo: "charge.refunded", idDoPagamento: "bp-est", alarme: "parcialmente_estornado" }));
    expect(c.enviadas).toEqual([]);
    await c.avisos.aoAplicar(entrada({ tipo: "charge.refunded", idDoPagamento: "bp-est", alarme: "estorno_confirmado" }));
    expect(c.resumo()).toEqual([["COB-08", "pagamento:in_compra:estorno"]]);
    expect(c.renderizar("COB-08").text).toContain("US$ 1,95");
  });
});

describe("ligação com processarEventoStripe", () => {
  const evento = {
    id: "evt_1",
    tipo: "invoice.payment_failed",
    livemode: false,
    objeto: { id: "in_falhou", amount_due: 195, currency: "usd", amount_paid: 0 } as Record<string, unknown>,
  };
  const deps = (desfecho: DesfechoDoEvento, aoAplicar: (e: EntradaDeAvisoStripe) => Promise<void>) => ({
    modo: "teste" as const,
    lerAssinatura: async (): Promise<never> => {
      throw new Error("não deveria reler");
    },
    lerCobranca: async (): Promise<never> => {
      throw new Error("não deveria reler");
    },
    faturaDoPagamento: async () => null,
    cancelarAssinatura: async () => {},
    aplicar: async () => desfecho,
    avisosDeCobranca: { aoAplicar },
  });

  it("aplicado: entrega a fatura (valor devido e moeda) ao aviso", async () => {
    const recebidas: EntradaDeAvisoStripe[] = [];
    await processarEventoStripe(
      deps({ resultado: "aplicado", organization_id: ORG }, async (e) => {
        recebidas.push(e);
      }),
      evento,
    );
    expect(recebidas).toEqual([
      expect.objectContaining({
        tipo: "invoice.payment_failed",
        organizationId: ORG,
        fatura: { id: "in_falhou", valorDevidoCents: 195, moeda: "usd" },
      }),
    ]);
  });

  it.each(["repetido", "divergente", "ignorado"])("%s não chama o aviso", async (resultado) => {
    const aoAplicar = vi.fn(async () => {});
    await processarEventoStripe(deps({ resultado, organization_id: ORG }, aoAplicar), evento);
    expect(aoAplicar).not.toHaveBeenCalled();
  });

  it("aviso que lança não muda o desfecho", async () => {
    const r = await processarEventoStripe(
      deps({ resultado: "aplicado", organization_id: ORG }, async () => {
        throw new Error("smtp");
      }),
      evento,
    );
    expect(r.resultado).toBe("aplicado");
  });
});
