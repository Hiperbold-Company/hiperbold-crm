/**
 * Webhook da Stripe dos planos (empresas dos EUA, D-253).
 *
 * 1. Assinatura do `Stripe-Signature` com `STRIPE_PLANOS_WEBHOOK_SECRET`
 *    (`assinaturaStripeValida`: HMAC-SHA256, tempo constante, janela de 300 s).
 * 2. O corpo é lido no formato "snapshot" da versão fixada (`STRIPE_VERSION`,
 *    2026-08-26.dahlia), só pelo que serve de PONTEIRO: tipo, id do evento, id
 *    da assinatura, do customer e da fatura.
 * 3. O estado vem da Stripe: a assinatura é relida por GET (metadata com a
 *    organização, o plano e o ciclo que o servidor escreveu; período; cancelar
 *    no fim). Evento fora de ordem não regride nada.
 * 4. Uma chamada a `fn_billing_stripe_aplicar_evento`, que grava o recibo e
 *    aplica na mesma transação (repetido = sem efeito; falha = sem recibo).
 *    O recibo guarda o alarme do desfecho (`billing_stripe_eventos.alarme`), e o
 *    repetido o devolve: a reentrega volta a avisar (ver `avisarDesfecho`).
 *
 * O `livemode` do evento tem de bater com o modo da chave configurada
 * (`sk_live`/`rk_live` = produção). Divergente (chave de produção recebendo
 * evento de teste, ou o contrário) não relê nada na Stripe nem chega ao banco:
 * sem recibo, a rota responde erro e a Stripe reentrega depois que a chave for
 * corrigida (o banco também recusa, `billing_livemode_divergente`, antes do recibo).
 *
 * Reembolso (`charge.refunded`) e disputa (`charge.dispute.created`, `charge.dispute.closed`): a cobrança é
 * relida por GET (customer, PaymentIntent, total reembolsado acumulado) e a fatura sai de `GET /invoice_payments`
 * filtrado pelo PaymentIntent (na dahlia a cobrança não aponta mais para a fatura). O banco acha a
 * organização pelo pagamento dessa fatura, nunca pelo corpo, e confere o customer.
 *
 * Estorno total e disputa perdida (D-086, decisão de 04/12) cortam o plano no banco quando o pagamento
 * sustenta o período vigente, e o banco devolve em `cancelar_assinatura` a assinatura do CONTRATO para
 * cancelar na Stripe. Quem chama a Stripe é este módulo (`DELETE /subscriptions/{id}`), depois de o banco
 * gravar o pedido: falhou, a rota responde erro, a Stripe reentrega, e o banco devolve o pedido pendente de
 * novo no `repetido` (só na reentrega do evento que gravou o pedido). A conciliação diária (`conciliar.ts`) refaz o
 * cancelamento pendente sem depender da reentrega; um `invoice.paid` aplicado depois limpa o pedido.
 */
import { z } from "zod";

import { assinaturaStripeValida, type ModoDaChaveStripe } from "@/lib/stripe/comum";

import type { AssinaturaDaStripe, CobrancaDaStripe } from "./cliente";

export const EVENTOS_DOS_PLANOS = [
  "checkout.session.completed",
  "invoice.paid",
  "invoice.payment_failed",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "charge.refunded",
  "charge.dispute.created",
  "charge.dispute.closed",
] as const;

/** Os eventos de dinheiro devolvido ou contestado: organização pelo pagamento da fatura, cobrança relida. */
const EVENTOS_DA_COBRANCA = ["charge.refunded", "charge.dispute.created", "charge.dispute.closed"] as const;
const EVENTOS_DE_DISPUTA = ["charge.dispute.created", "charge.dispute.closed"] as const;

const id = z.union([z.string(), z.object({ id: z.string() })]).transform((v) => (typeof v === "string" ? v : v.id));

const eventoSchema = z.object({
  id: z.string().regex(/^evt_[A-Za-z0-9]{1,128}$/),
  type: z.string().min(1).max(100),
  livemode: z.boolean().nullish(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});

const sessaoSchema = z.object({
  mode: z.string().nullish(),
  customer: id.nullish(),
  subscription: id.nullish(),
});

/** dahlia: a assinatura da fatura mora em `parent.subscription_details.subscription`. */
const faturaSchema = z.object({
  id: z.string(),
  customer: id.nullish(),
  amount_paid: z.number().int().nullish(),
  /** Total com desconto e sem imposto; com os descontos dá o valor antes do cupom. */
  total_excluding_tax: z.number().int().nullish().catch(undefined),
  /** Cupom (promotion code) da conta da plataforma: o desconto de cada um. Ilegível vira ausente (régua antiga). */
  total_discount_amounts: z.array(z.object({ amount: z.number().int() })).nullish().catch(undefined),
  currency: z.string().nullish(),
  /** Só `subscription_cycle` pode ser renovação (o banco também exige a compra já aplicada); o resto é compra. */
  billing_reason: z.string().max(100).nullish(),
  parent: z
    .object({ subscription_details: z.object({ subscription: id.nullish() }).nullish() })
    .nullish(),
});

const assinaturaPonteiroSchema = z.object({ id: z.string() });

/** Ponteiro da cobrança: o id na `charge.refunded`, o campo `charge` na disputa. */
const cobrancaPonteiroSchema = z.object({ id: z.string().regex(/^(ch|py)_[A-Za-z0-9]{1,128}$/) });
const disputaPonteiroSchema = z.object({
  charge: id.pipe(z.string().regex(/^(ch|py)_[A-Za-z0-9]{1,128}$/)),
  amount: z.number().int().nullish(),
  currency: z.string().nullish(),
  /** `charge.dispute.closed`: `lost` corta como estorno total; `won` e o resto só avisam. */
  status: z.string().max(50).nullish(),
});

export interface EventoDaStripe {
  id: string;
  tipo: string;
  /** `livemode` do envelope; ausente vira `null` e conta como divergente. */
  livemode: boolean | null;
  objeto: Record<string, unknown>;
}

/** Assinatura conferida e envelope lido; `null` para tudo que não for evento assinado e válido. Nunca lança. */
export function eventoVerificado(corpoCru: string, cabecalho: string | null, segredo: string, agora: Date): EventoDaStripe | null {
  if (!assinaturaStripeValida(corpoCru, cabecalho, segredo, agora)) return null;
  let json: unknown;
  try {
    json = JSON.parse(corpoCru);
  } catch {
    return null;
  }
  const lido = eventoSchema.safeParse(json);
  if (!lido.success) return null;
  return { id: lido.data.id, tipo: lido.data.type, livemode: lido.data.livemode ?? null, objeto: lido.data.data.object };
}

export interface DadosDoEvento {
  /** O `livemode` do evento; o banco confere contra o modo da chave e ignora o divergente. */
  livemode?: boolean | null;
  /** O status da assinatura RELIDA; `invoice.paid` de assinatura `canceled`/`incomplete_expired` não concede. */
  status_assinatura?: string;
  organization_id?: string;
  customer?: string;
  subscription?: string;
  cancel_at_period_end?: boolean;
  periodo_inicio?: number;
  periodo_fim?: number;
  plan_id?: string;
  ciclo?: string;
  invoice_id?: string;
  valor_cents?: number;
  /**
   * `invoice.paid` com cupom: valor antes dos descontos e sem imposto (`total_excluding_tax` + descontos) e a
   * soma de `total_discount_amounts`. O banco só usa os dois quando pago + desconto = bruto (migration 1190).
   */
  valor_bruto_cents?: number;
  desconto_cents?: number;
  moeda?: string;
  /** `charge.refunded`: total reembolsado ACUMULADO da cobrança relida (centavos de dólar). */
  valor_reembolsado_cents?: number;
  /** `charge.dispute.created` e `charge.dispute.closed`: valor contestado. */
  valor_em_disputa_cents?: number;
  /** `charge.dispute.closed`: o desfecho (`lost` = estorno total; `won`; outros). */
  status_da_disputa?: string;
  /**
   * O `billing_reason` da fatura. Só `subscription_cycle` PODE ser renovação, e só com um pagamento Stripe já
   * aplicado da mesma assinatura (o banco confere); ausente ou qualquer outro conta como compra.
   */
  motivo_da_fatura?: string;
}

/** O que a assinatura relida diz, no formato de `fn_billing_stripe_aplicar_evento`. Pura. */
export function dadosDaAssinatura(a: AssinaturaDaStripe): DadosDoEvento {
  const item = a.items.data[0]!;
  const meta = a.metadata ?? {};
  return {
    status_assinatura: a.status,
    organization_id: meta.organization_id,
    customer: a.customer,
    subscription: a.id,
    cancel_at_period_end: a.cancel_at_period_end || (a.cancel_at ?? null) !== null,
    periodo_inicio: item.current_period_start,
    periodo_fim: item.current_period_end,
    plan_id: meta.plan_id,
    ciclo: meta.ciclo,
  };
}

/** De qual assinatura o evento fala (ponteiro), e o que da fatura entra no `invoice.paid`. Pura. */
export function ponteirosDoEvento(e: EventoDaStripe): {
  subscription: string | null;
  customer: string | null;
  fatura?: {
    id: string;
    valorCents: number;
    moeda: string;
    motivo: string | null;
    desconto?: { brutoCents: number; descontoCents: number };
  };
} {
  if (e.tipo === "checkout.session.completed") {
    const s = sessaoSchema.safeParse(e.objeto);
    if (!s.success || s.data.mode !== "subscription") return { subscription: null, customer: null };
    return { subscription: s.data.subscription ?? null, customer: s.data.customer ?? null };
  }
  if (e.tipo === "invoice.paid" || e.tipo === "invoice.payment_failed") {
    const f = faturaSchema.safeParse(e.objeto);
    if (!f.success) return { subscription: null, customer: null };
    const descontoCents = (f.data.total_discount_amounts ?? []).reduce((soma, d) => soma + d.amount, 0);
    const semImposto = f.data.total_excluding_tax;
    return {
      subscription: f.data.parent?.subscription_details?.subscription ?? null,
      customer: f.data.customer ?? null,
      fatura: {
        id: f.data.id,
        valorCents: f.data.amount_paid ?? 0,
        moeda: (f.data.currency ?? "").toUpperCase(),
        motivo: f.data.billing_reason ?? null,
        ...(descontoCents > 0 && semImposto != null
          ? { desconto: { brutoCents: semImposto + descontoCents, descontoCents } }
          : {}),
      },
    };
  }
  if (e.tipo === "customer.subscription.updated" || e.tipo === "customer.subscription.deleted") {
    const s = assinaturaPonteiroSchema.safeParse(e.objeto);
    return { subscription: s.success ? s.data.id : null, customer: null };
  }
  return { subscription: null, customer: null };
}

/**
 * O que o webhook entrega a quem avisa o cliente (`lib/email/conta-e-cobranca/gatilhos-de-cobranca-stripe.ts`)
 * depois de o banco aplicar o evento.
 */
export interface EntradaDeAvisoStripe {
  tipo: string;
  resultado: string;
  organizationId: string | null;
  alarme: string | null;
  /** `payment_id` do retorno do banco: o pagamento gravado (invoice.paid) ou a linha REFUNDED (reembolso). */
  idDoPagamento: string | null;
  /** invoice.payment_failed: a fatura do evento assinado (id, valor devido e moeda). */
  fatura?: { id: string; valorDevidoCents: number | null; moeda: string | null } | null;
}

export interface AvisosDeCobrancaStripe {
  aoAplicar(entrada: EntradaDeAvisoStripe): Promise<void>;
}

export interface DependenciasDoWebhook {
  modo: ModoDaChaveStripe;
  lerAssinatura: (id: string) => Promise<AssinaturaDaStripe>;
  /** Relê a cobrança (reembolso e disputa). */
  lerCobranca: (id: string) => Promise<CobrancaDaStripe>;
  /** A fatura paga pelo PaymentIntent; `null` quando o pagamento não é de fatura. */
  faturaDoPagamento: (paymentIntent: string) => Promise<string | null>;
  aplicar: (
    eventId: string,
    tipo: string,
    modo: ModoDaChaveStripe,
    dados: DadosDoEvento,
  ) => Promise<DesfechoDoEvento>;
  /** `DELETE /subscriptions/{id}`: o cancelamento que o corte do estorno total pediu. */
  cancelarAssinatura: (id: string) => Promise<void>;
  /**
   * E-mails de cobrança ao cliente (`gatilhos-de-cobranca-stripe.ts`), chamados só com o evento `aplicado`.
   * Opcional: sem ele, o processamento é o mesmo e nenhum e-mail sai. Falha dele nunca muda o desfecho.
   */
  avisosDeCobranca?: AvisosDeCobrancaStripe;
}

export interface DesfechoDoEvento {
  resultado: string;
  organization_id: string | null;
  alarme?: string | null;
  /** O pagamento que o banco gravou (`invoice.paid`) ou a linha REFUNDED (`charge.refunded`); senão nulo. */
  payment_id?: string | null;
  motivo?: string | null;
  /** Reembolso (acumulado) ou valor da disputa, em centavos de dólar; vai na auditoria. */
  valor_cents?: number | null;
  /**
   * Estorno total ou disputa perdida: o que o corte fez no contrato (`estorno_cortou_acesso`,
   * `estorno_encurtou_periodo`, `estorno_de_periodo_antigo`, `estorno_corte_falhou`).
   */
  corte?: string | null;
  /** A assinatura do CONTRATO que o banco pediu para cancelar na Stripe (nunca do corpo do evento). */
  cancelar_assinatura?: string | null;
  /** Preenchido aqui, não pelo banco: o resultado do `DELETE /subscriptions/{id}`. */
  cancelamento?: "feito" | "falhou";
  /**
   * Preenchido aqui, não pelo banco: o objeto da disputa não passou na validação (sem cobrança legível). O banco
   * grava `sem_vinculo` final; o alarme avisa, porque pode ser dinheiro contestado que ninguém viu.
   */
  disputa_ilegivel?: boolean;
}

/** O banco ignorou o `invoice.paid` (ou o checkout) porque a assinatura relida está `canceled`/`incomplete_expired`. */
export const MOTIVO_ASSINATURA_ENCERRADA_NA_STRIPE = "assinatura_encerrada_na_stripe";
/** Preenchido aqui, não pelo banco: `invoice.paid` ignorado por assinatura encerrada COM valor pago (> 0). */
export const ALARME_COBRANCA_EM_ASSINATURA_ENCERRADA = "cobranca_em_assinatura_encerrada";

/** Desfecho sem recibo: a rota responde erro (não 2xx) para a Stripe reentregar. */
export const RESULTADO_RECUSADO = "recusado";
export const MOTIVO_LIVEMODE_DIVERGENTE = "livemode_divergente";
/**
 * Reembolso ou disputa de customer nosso cuja fatura ainda não tem pagamento gravado (chegou antes do
 * `invoice.paid`). O banco sai sem recibo; a rota responde erro para a Stripe reentregar depois.
 */
export const RESULTADO_PAGAMENTO_AINDA_NAO_GRAVADO = "pagamento_ainda_nao_gravado";
/**
 * Reembolso ou disputa de fatura cujo `invoice.paid` já chegou e saiu divergente ou ignorado: o pagamento nunca vai
 * existir. O banco grava o recibo `ignorado` com este motivo (fim, sem reentrega) e este módulo avisa.
 */
export const MOTIVO_FATURA_NAO_APLICADA = "fatura_nao_aplicada";

/**
 * Desfecho sem recibo que a Stripe precisa reentregar, com a resposta da rota (nunca 2xx). `null` para o
 * resto, que responde 2xx. Pura.
 */
export function reentregaPedida(
  r: Pick<DesfechoDoEvento, "resultado" | "cancelamento">,
): { status: 409 | 503; code: "state_conflict" | "upstream_unavailable"; mensagem: string } | null {
  // O banco gravou o corte e o pedido; a Stripe não cancelou. Sem 2xx, a Stripe reentrega e o banco
  // devolve o pedido pendente no `repetido` para tentar de novo.
  if (r.cancelamento === "falhou") {
    return { status: 503, code: "upstream_unavailable", mensagem: "Cancelamento da assinatura na Stripe pendente; reenvie depois." };
  }
  if (r.resultado === RESULTADO_RECUSADO) {
    return { status: 409, code: "state_conflict", mensagem: "Aviso de outro modo da Stripe (teste x produção)." };
  }
  if (r.resultado === RESULTADO_PAGAMENTO_AINDA_NAO_GRAVADO) {
    return { status: 503, code: "upstream_unavailable", mensagem: "Pagamento da fatura ainda não registrado; reenvie depois." };
  }
  return null;
}

/** O `livemode` que a chave configurada espera. */
export function livemodeBate(e: Pick<EventoDaStripe, "livemode">, modo: ModoDaChaveStripe): boolean {
  return e.livemode === (modo === "producao");
}

/**
 * Reembolso e disputa: relê a cobrança e acha a fatura pelo PaymentIntent. Sem cobrança legível ou
 * sem fatura, vai sem `invoice_id` e o banco grava `sem_vinculo`. Com fatura de customer nosso ainda sem
 * pagamento gravado, o banco devolve `pagamento_ainda_nao_gravado` sem recibo (a Stripe reentrega). Erro da Stripe PROPAGA (reentrega).
 */
async function dadosDaCobranca(deps: DependenciasDoWebhook, e: EventoDaStripe): Promise<DadosDoEvento> {
  const disputa = (EVENTOS_DE_DISPUTA as readonly string[]).includes(e.tipo) ? disputaPonteiroSchema.safeParse(e.objeto) : null;
  const idDaCobranca = disputa ? (disputa.success ? disputa.data.charge : null) : (cobrancaPonteiroSchema.safeParse(e.objeto).data?.id ?? null);
  if (!idDaCobranca) return {};
  const c = await deps.lerCobranca(idDaCobranca);
  const fatura = c.payment_intent ? await deps.faturaDoPagamento(c.payment_intent) : null;
  const base: DadosDoEvento = { customer: c.customer ?? undefined, moeda: c.currency.toUpperCase(), ...(fatura ? { invoice_id: fatura } : {}) };
  if (disputa) {
    return {
      ...base,
      valor_em_disputa_cents: disputa.success ? (disputa.data.amount ?? undefined) : undefined,
      ...(e.tipo === "charge.dispute.closed" && disputa.success && disputa.data.status ? { status_da_disputa: disputa.data.status } : {}),
    };
  }
  return { ...base, valor_reembolsado_cents: c.amount_refunded };
}

/** Status em que a assinatura já não cobra: o cancelamento pedido está cumprido. */
const ASSINATURA_ENCERRADA = ["canceled", "incomplete_expired"];

/**
 * O cancelamento que o corte do estorno total pediu (`DELETE /subscriptions/{id}`). Falhou: relê a assinatura, e
 * já encerrada conta como feito (cancelar duas vezes, ou cancelada pelo painel). Nunca lança: o banco já gravou o
 * corte, e o desfecho `falhou` faz a rota pedir a reentrega.
 */
async function cancelarNaStripe(deps: DependenciasDoWebhook, assinatura: string): Promise<"feito" | "falhou"> {
  if (!/^sub_[A-Za-z0-9]{1,128}$/.test(assinatura)) return "falhou";
  try {
    await deps.cancelarAssinatura(assinatura);
    return "feito";
  } catch {
    try {
      const relida = await deps.lerAssinatura(assinatura);
      return ASSINATURA_ENCERRADA.includes(relida.status) ? "feito" : "falhou";
    } catch {
      return "falhou";
    }
  }
}

/** Relê a assinatura e aplica. Erro da Stripe ou do banco PROPAGA: a rota responde 500 e a Stripe reentrega. */
/** A fatura do `invoice.payment_failed`, só para o aviso ao cliente: `amount_paid` é 0 nela, o devido é `amount_due`. */
const faturaDevidaSchema = z.object({
  id: z.string().regex(/^in_[A-Za-z0-9]{1,128}$/),
  amount_due: z.number().int().nullish().catch(undefined),
  currency: z.string().max(10).nullish().catch(undefined),
});

/**
 * Processa o evento e, quando o banco o APLICOU, enfileira o e-mail de cobrança ao cliente (o mesmo do Asaas).
 * O aviso nunca lança nem muda o desfecho: a resposta à Stripe continua sendo a do banco.
 */
export async function processarEventoStripe(deps: DependenciasDoWebhook, e: EventoDaStripe): Promise<DesfechoDoEvento> {
  const r = await processarSemAviso(deps, e);
  if (deps.avisosDeCobranca && r.resultado === "aplicado" && r.organization_id) {
    const fatura = e.tipo === "invoice.payment_failed" ? faturaDevidaSchema.safeParse(e.objeto) : null;
    try {
      await deps.avisosDeCobranca.aoAplicar({
        tipo: e.tipo,
        resultado: r.resultado,
        organizationId: r.organization_id,
        alarme: r.alarme ?? null,
        idDoPagamento: r.payment_id ?? null,
        fatura: fatura?.success
          ? { id: fatura.data.id, valorDevidoCents: fatura.data.amount_due ?? null, moeda: fatura.data.currency ?? null }
          : null,
      });
    } catch {
      // O gatilho já trata a própria falha; isto só garante que nada escapa para a resposta do webhook.
    }
  }
  return r;
}

async function processarSemAviso(deps: DependenciasDoWebhook, e: EventoDaStripe): Promise<DesfechoDoEvento> {
  // Divergente: nada é relido nem gravado (sem recibo, a Stripe reentrega quando a chave for corrigida).
  if (!livemodeBate(e, deps.modo)) {
    return { resultado: RESULTADO_RECUSADO, organization_id: null, motivo: MOTIVO_LIVEMODE_DIVERGENTE };
  }
  // Fora da lista: nada é relido; o banco grava o recibo ignorado.
  if (!(EVENTOS_DOS_PLANOS as readonly string[]).includes(e.tipo)) {
    return deps.aplicar(e.id, e.tipo, deps.modo, { livemode: e.livemode });
  }
  if ((EVENTOS_DA_COBRANCA as readonly string[]).includes(e.tipo)) {
    const disputaIlegivel =
      (EVENTOS_DE_DISPUTA as readonly string[]).includes(e.tipo) && !disputaPonteiroSchema.safeParse(e.objeto).success;
    const aplicado = await deps.aplicar(e.id, e.tipo, deps.modo, { livemode: e.livemode, ...(await dadosDaCobranca(deps, e)) });
    const r = disputaIlegivel ? { ...aplicado, disputa_ilegivel: true } : aplicado;
    return r.cancelar_assinatura ? { ...r, cancelamento: await cancelarNaStripe(deps, r.cancelar_assinatura) } : r;
  }
  const p = ponteirosDoEvento(e);
  let dados: DadosDoEvento = {};
  if (p.subscription) {
    dados = dadosDaAssinatura(await deps.lerAssinatura(p.subscription));
    // O customer do evento não pode divergir do da assinatura relida.
    if (p.customer && p.customer !== dados.customer) dados = { ...dados, customer: undefined };
  }
  if (e.tipo === "invoice.paid" && p.fatura) {
    dados = {
      ...dados,
      invoice_id: p.fatura.id,
      valor_cents: p.fatura.valorCents,
      moeda: p.fatura.moeda,
      ...(p.fatura.motivo ? { motivo_da_fatura: p.fatura.motivo } : {}),
      ...(p.fatura.desconto
        ? { valor_bruto_cents: p.fatura.desconto.brutoCents, desconto_cents: p.fatura.desconto.descontoCents }
        : {}),
    };
  }
  const r = await deps.aplicar(e.id, e.tipo, deps.modo, { livemode: e.livemode, ...dados });
  // Fatura COBRADA de assinatura que a Stripe já encerrou: o banco ignora (não concede), mas o dinheiro entrou.
  if (
    e.tipo === "invoice.paid" &&
    r.resultado === "ignorado" &&
    r.motivo === MOTIVO_ASSINATURA_ENCERRADA_NA_STRIPE &&
    !r.alarme &&
    (dados.valor_cents ?? 0) > 0
  ) {
    // Calculado aqui, não gravado no recibo: limitação conhecida, a reentrega (repetido) não o avisa de novo.
    return { ...r, alarme: ALARME_COBRANCA_EM_ASSINATURA_ENCERRADA, valor_cents: dados.valor_cents };
  }
  return r;
}

/**
 * Alarmes que pedem gente (Sentry + auditoria), nunca só log. `assinatura_duplicada` e
 * `troca_de_plano_com_periodo_vigente` são dinheiro cobrado sem efeito no contrato (nível error);
 * `plano_do_metadata_diverge_do_contrato` é a renovação aplicada com o plano do contrato, que o admin
 * trocou, enquanto a assinatura na Stripe segue cobrando o preço do plano antigo (nível warning).
 * `renovacao_valor_abaixo_do_ciclo` é renovação paga abaixo do preço em USD do plano do contrato: o banco não
 * concede (mesma régua do Asaas) e alguém decide se cobra a diferença ou estorna (nível error);
 * `compra_valor_abaixo_do_preco` é a mesma coisa na primeira fatura. `estorno_confirmado` (reembolso total) e
 * `disputa_perdida` são dinheiro devolvido: o banco corta o plano quando o pagamento sustenta o período vigente
 * (D-086) e este módulo cancela a assinatura na Stripe; o desfecho do corte vai em `corte` (nível error).
 * `disputa_aberta` é dinheiro retido, ainda sem corte (nível error); `parcialmente_estornado` só avisa, o
 * pagamento continua valendo. `cobranca_em_assinatura_encerrada` vem deste módulo, não do banco: `invoice.paid` com
 * valor pago de assinatura já encerrada na Stripe, ignorado sem conceder; alguém estorna ou concede à mão (nível error).
 */
export const ALARMES_QUE_AVISAM = [
  "assinatura_duplicada",
  "troca_de_plano_com_periodo_vigente",
  "plano_do_metadata_diverge_do_contrato",
  "renovacao_valor_abaixo_do_ciclo",
  "compra_valor_abaixo_do_preco",
  "estorno_confirmado",
  "parcialmente_estornado",
  "disputa_aberta",
  "disputa_perdida",
  "cobranca_em_assinatura_encerrada",
] as const;

/** Disputa encerrada sem perda (`won` ou outro desfecho): só o recibo e um aviso informativo, sem auditoria própria. */
export const ALARMES_INFORMATIVOS = ["disputa_ganha", "disputa_encerrada"] as const;

const ACAO_DO_ALARME = {
  assinatura_duplicada: "billing.stripe_assinatura_duplicada",
  troca_de_plano_com_periodo_vigente: "billing.stripe_troca_de_plano_recusada",
  plano_do_metadata_diverge_do_contrato: "billing.stripe_plano_do_metadata_diverge",
  renovacao_valor_abaixo_do_ciclo: "billing.stripe_renovacao_abaixo_do_ciclo",
  compra_valor_abaixo_do_preco: "billing.stripe_compra_abaixo_do_preco",
  estorno_confirmado: "billing.stripe_reembolso_total",
  parcialmente_estornado: "billing.stripe_reembolso_parcial",
  disputa_aberta: "billing.stripe_disputa_aberta",
  disputa_perdida: "billing.stripe_disputa_perdida",
  cobranca_em_assinatura_encerrada: "billing.stripe_cobranca_em_assinatura_encerrada",
} as const;

const NIVEL_DO_ALARME: Record<(typeof ALARMES_QUE_AVISAM)[number], "warning" | "error"> = {
  assinatura_duplicada: "error",
  troca_de_plano_com_periodo_vigente: "error",
  plano_do_metadata_diverge_do_contrato: "warning",
  renovacao_valor_abaixo_do_ciclo: "error",
  compra_valor_abaixo_do_preco: "error",
  estorno_confirmado: "error",
  parcialmente_estornado: "warning",
  disputa_aberta: "error",
  disputa_perdida: "error",
  cobranca_em_assinatura_encerrada: "error",
};

/** O corte que pede gente: nada cortado (pagamento antigo, o admin decide) ou o corte falhou no banco. */
const NIVEL_DO_CORTE: Record<string, "warning" | "error"> = {
  estorno_de_periodo_antigo: "warning",
  estorno_corte_falhou: "error",
};
/** O corte que mudou o contrato: vira a linha de auditoria `billing.stripe_corte_por_estorno`. */
const CORTES_QUE_AUDITAM = ["estorno_cortou_acesso", "estorno_encurtou_periodo"];

export interface AvisosDoDesfecho {
  /** Sentry.captureMessage (a rota injeta; nunca lança). */
  capturar: (mensagem: string, contexto: { level: "info" | "warning" | "error"; tags: Record<string, string>; extra: Record<string, unknown> }) => void;
  auditar: (entrada: {
    action:
      | "billing.stripe_event_applied"
      | "billing.stripe_event_ignored"
      | "billing.stripe_assinatura_duplicada"
      | "billing.stripe_troca_de_plano_recusada"
      | "billing.stripe_plano_do_metadata_diverge"
      | "billing.stripe_renovacao_abaixo_do_ciclo"
      | "billing.stripe_compra_abaixo_do_preco"
      | "billing.stripe_reembolso_total"
      | "billing.stripe_reembolso_parcial"
      | "billing.stripe_disputa_aberta"
      | "billing.stripe_disputa_perdida"
      | "billing.stripe_cobranca_em_assinatura_encerrada"
      | "billing.stripe_corte_por_estorno";
    organizationId: string | null;
    metadata: Record<string, unknown>;
  }) => Promise<void>;
}

/**
 * O que o desfecho do banco exige de quem opera: aplicado audita; ignorado com motivo (livemode divergente,
 * assinatura encerrada na Stripe) audita; `assinatura_duplicada` (dois checkouts pagos, ou Stripe com Asaas vivo)
 * e `troca_de_plano_com_periodo_vigente` (Stripe de outro plano por cima de período pago) vão ao Sentry E à
 * auditoria, porque é dinheiro cobrado sem efeito que alguém precisa estornar à mão. Livemode divergente
 * (recusado, sem recibo) vai ao Sentry como aviso e à auditoria. Não há aviso
 * de plataforma pronto na Central (os avisos são por organização), por isso Sentry + auditoria.
 */
export async function avisarDesfecho(
  avisos: AvisosDoDesfecho,
  e: Pick<EventoDaStripe, "id" | "tipo">,
  r: DesfechoDoEvento,
): Promise<void> {
  const base = { tipo: e.tipo, event_id: e.id };
  if (r.resultado === "aplicado" && r.organization_id) {
    await avisos.auditar({ action: "billing.stripe_event_applied", organizationId: r.organization_id, metadata: base });
  }
  if ((r.resultado === "ignorado" || r.resultado === RESULTADO_RECUSADO) && r.motivo) {
    await avisos.auditar({ action: "billing.stripe_event_ignored", organizationId: r.organization_id, metadata: { ...base, motivo: r.motivo } });
  }
  // Chave e eventos de modos diferentes: configuração errada da instalação, alguém precisa corrigir a chave.
  if (r.resultado === RESULTADO_RECUSADO && r.motivo === MOTIVO_LIVEMODE_DIVERGENTE) {
    avisos.capturar(`[stripe-planos] ${MOTIVO_LIVEMODE_DIVERGENTE}`, {
      level: "warning",
      tags: { subsystem: "billing", provedor: "stripe", motivo: MOTIVO_LIVEMODE_DIVERGENTE },
      extra: { ...base },
    });
  }
  // Reembolso ou disputa antes do pagamento: a Stripe reentrega; se o pagamento nunca vier, alguém precisa olhar.
  if (r.resultado === RESULTADO_PAGAMENTO_AINDA_NAO_GRAVADO) {
    avisos.capturar(`[stripe-planos] ${RESULTADO_PAGAMENTO_AINDA_NAO_GRAVADO}`, {
      level: "warning",
      tags: { subsystem: "billing", provedor: "stripe", resultado: RESULTADO_PAGAMENTO_AINDA_NAO_GRAVADO },
      extra: { ...base, organization_id: r.organization_id, ...(r.valor_cents != null ? { valor_cents: r.valor_cents } : {}) },
    });
  }
  // O alarme do banco sai DEPOIS do commit. No `repetido`, o banco devolve o alarme gravado no recibo, e ele sai de
  // novo com `origem: "reentrega"`. Cobre o processo que caiu entre o commit e o aviso, ANTES do 2xx (a Stripe
  // reentrega); aviso que falha depois do 2xx não volta. A Stripe também pode reentregar um evento já respondido com
  // 2xx (ou alguém reenviar pelo painel): aí o alarme sai em dobro, o que é preferível a alarme perdido. O corte, o
  // motivo e o valor não são gravados no recibo e não voltam na reentrega.
  const reentrega = r.resultado === "repetido" ? { origem: "reentrega" } : {};
  if (r.alarme && (ALARMES_QUE_AVISAM as readonly string[]).includes(r.alarme)) {
    avisos.capturar(`[stripe-planos] ${r.alarme}`, {
      level: NIVEL_DO_ALARME[r.alarme as keyof typeof NIVEL_DO_ALARME],
      tags: { subsystem: "billing", provedor: "stripe", alarme: r.alarme },
      extra: { ...base, resultado: r.resultado, organization_id: r.organization_id, ...reentrega },
    });
    await avisos.auditar({
      action: ACAO_DO_ALARME[r.alarme as keyof typeof ACAO_DO_ALARME],
      organizationId: r.organization_id,
      metadata: {
        ...base,
        resultado: r.resultado,
        alarme: r.alarme,
        ...(r.valor_cents != null ? { valor_cents: r.valor_cents } : {}),
        ...reentrega,
      },
    });
  }
  if (r.alarme && (ALARMES_INFORMATIVOS as readonly string[]).includes(r.alarme)) {
    avisos.capturar(`[stripe-planos] ${r.alarme}`, {
      level: "info",
      tags: { subsystem: "billing", provedor: "stripe", alarme: r.alarme },
      extra: { ...base, resultado: r.resultado, organization_id: r.organization_id, ...reentrega },
    });
  }
  // D-086: o corte do estorno total (reembolso total ou disputa perdida).
  if (r.corte && CORTES_QUE_AUDITAM.includes(r.corte)) {
    await avisos.auditar({
      action: "billing.stripe_corte_por_estorno",
      organizationId: r.organization_id,
      metadata: {
        ...base,
        corte: r.corte,
        motivo: r.alarme === "disputa_perdida" ? "disputa_perdida" : "estorno_total",
        cancelamento_na_stripe_pedido: Boolean(r.cancelar_assinatura),
        ...(r.cancelamento ? { cancelamento_na_stripe: r.cancelamento } : {}),
        ...(r.valor_cents != null ? { valor_cents: r.valor_cents } : {}),
      },
    });
  }
  // Nova tentativa (reentrega do evento que pediu o cancelamento) que cancelou a assinatura: o rastro do corte.
  if (r.resultado === "repetido" && r.cancelamento === "feito") {
    await avisos.auditar({
      action: "billing.stripe_corte_por_estorno",
      organizationId: r.organization_id,
      metadata: { ...base, origem: "reentrega", cancelamento_na_stripe: "feito" },
    });
  }
  // O invoice.paid da fatura saiu divergente ou ignorado e agora o dinheiro voltou: fim no banco, mas alguém confere.
  if (r.resultado === "ignorado" && r.motivo === MOTIVO_FATURA_NAO_APLICADA) {
    avisos.capturar(`[stripe-planos] ${MOTIVO_FATURA_NAO_APLICADA}`, {
      level: "warning",
      tags: { subsystem: "billing", provedor: "stripe", motivo: MOTIVO_FATURA_NAO_APLICADA },
      extra: { ...base, organization_id: r.organization_id, ...(r.valor_cents != null ? { valor_cents: r.valor_cents } : {}) },
    });
  }
  // Disputa com objeto ilegível: o banco grava sem_vinculo final, então o aviso é a única pista.
  if (r.disputa_ilegivel) {
    avisos.capturar("[stripe-planos] disputa_ilegivel", {
      level: "warning",
      tags: { subsystem: "billing", provedor: "stripe", motivo: "disputa_ilegivel" },
      extra: { ...base, resultado: r.resultado },
    });
  }
  if (r.corte && NIVEL_DO_CORTE[r.corte]) {
    avisos.capturar(`[stripe-planos] ${r.corte}`, {
      level: NIVEL_DO_CORTE[r.corte]!,
      tags: { subsystem: "billing", provedor: "stripe", corte: r.corte },
      extra: { ...base, resultado: r.resultado, organization_id: r.organization_id },
    });
  }
  // A assinatura segue cobrando na Stripe: a rota pede a reentrega, mas alguém precisa saber já.
  if (r.cancelamento === "falhou") {
    avisos.capturar("[stripe-planos] cancelamento_na_stripe_falhou", {
      level: "error",
      tags: { subsystem: "billing", provedor: "stripe", motivo: "cancelamento_na_stripe_falhou" },
      extra: { ...base, resultado: r.resultado, organization_id: r.organization_id },
    });
  }
}
