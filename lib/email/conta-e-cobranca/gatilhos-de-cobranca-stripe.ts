/**
 * Os gatilhos dos e-mails de cobrança dos planos pela STRIPE (empresas dos EUA, D-253): os mesmos e-mails, com os
 * mesmos templates e a mesma fila, que o Asaas dispara em `gatilhos-de-cobranca.ts`. Quem chama é o webhook
 * (`lib/billing/stripe/webhook.ts`, `processarEventoStripe`), logo DEPOIS de `fn_billing_stripe_aplicar_evento`
 * gravar o efeito, e SÓ com `resultado: "aplicado"`: `repetido`, `ja_aplicado`, `divergente`, `ignorado`,
 * `sem_vinculo` e `recusado` nunca chegam aqui. A reentrega da Stripe que escapar ainda bate na unicidade de
 * `billing_emails_enviados` (organização + e-mail + chave).
 *
 * O gatilho só ENFILEIRA (`fila.ts`); quem envia é o cron `enviar-emails-de-conta`. Falha aqui vira log e nunca
 * muda a resposta do webhook.
 *
 * ─── O que cada evento aplicado dispara (o espelho do Asaas) ────────────────
 *
 * invoice.paid (o pagamento gravado em `billing_payments`, `payment_id` do retorno do banco):
 *   - COMPRA (tudo que o banco não trata como renovação): COB-02 (chave `fatura:<in_…>`), com `primeiraCompra`
 *     quando a organização não tem OUTRO pagamento com período nem pedido de assinatura pago (Asaas incluído). É o
 *     COB-02 do pedido de assinatura do Asaas, que na Stripe não existe (não há `billing_orders`).
 *   - RENOVAÇÃO (`subscription_cycle` com outro pagamento da mesma assinatura, a régua de `v_renovacao` do banco):
 *     só o recibo, como a renovação do cartão do Asaas.
 *   - COB-03 nos dois casos (chave `pagamento:<in_…>`), em dólar. Fatura zerada (cupom de 100%) não tem recibo.
 *   - Forma de pagamento: cartão (a Stripe dos planos só cobra no cartão).
 *
 * invoice.payment_failed: COB-05 da renovação que não passou, com as mesmas cercas do PAYMENT_OVERDUE do Asaas:
 *   já pagou um dia; contrato `ativa`/`atrasada` com período pago; o período acaba em até 2 dias (a Stripe cobra no
 *   fim do período, e o fim do contrato é a 00h de São Paulo do dia SEGUINTE ao último dia pago, por isso a margem
 *   é um dia maior que a do Asaas); carência ainda não passou. Chave `pagamento:<in_…>`: a Stripe dispara este
 *   evento a cada nova tentativa da MESMA fatura, e o cliente recebe um aviso só. Valor = `amount_due` da fatura,
 *   em dólar; sem valor, não envia. Sem link de fatura (o botão leva à tela do plano). A primeira fatura que não
 *   passou (quem nunca pagou) não manda nada, como no Asaas.
 *   O banco roda `fn_billing_conferir_vencimento` neste evento: se ELE suspendeu a conta, o cron diário não verá a
 *   transição, então o COB-06 sai daqui (mesma chave do cron, `suspensao:<contrato>:<fim>`).
 *
 * customer.subscription.updated / deleted: COB-07 (cancelamento confirmado) quando o contrato ficou com
 *   `cancel_at_period_end` e o acesso ainda vai até uma data futura (`ativa`/`atrasada`). Mesma função e mesma
 *   chave do cancelamento pelo CRM (`cancelamento:<org>:<fim>`), então o `updated` e o `deleted` do mesmo período
 *   dão um e-mail só. O `deleted` depois de a Stripe desistir das tentativas (período já vencido) ou do corte por
 *   estorno não manda nada: não há "acesso até" verdadeiro a dizer.
 *
 * charge.refunded com `estorno_confirmado` (reembolso total): COB-08 (chave `pagamento:<in_…>:estorno`), com o
 *   valor da linha REFUNDED que o banco gravou, em dólar. Reembolso parcial não manda nada, como no Asaas.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ultimoDiaDoPeriodo } from "@/lib/billing/assinatura/estado-da-assinatura";
import type { AvisosDeCobrancaStripe, EntradaDeAvisoStripe } from "@/lib/billing/stripe/webhook";
import type { CicloDoPlano, MoedaDoEmail } from "@/lib/email/templates/_layout-transacional";
import { logger } from "@/lib/logger";

import { enfileirarEmailDeConta, type Enfileirador } from "./fila";
import { criarAvisoDeCancelamentoSobre, criarAvisoDeSuspensaoSobre } from "./gatilhos-de-conta";

const MS_POR_DIA = 24 * 60 * 60 * 1000;
/** Até quanto antes do fim do contrato a fatura que não passou ainda é a renovação dele. */
const MARGEM_DO_FIM_DO_PERIODO_MS = 2 * MS_POR_DIA;

export interface DepsDosGatilhosStripe {
  /** Injetável nos testes. O padrão é o enfileiramento real. */
  enfileirar?: Enfileirador;
  agora?: () => Date;
}

interface PagamentoStripe {
  id: string;
  gross_cents: number;
  currency: string | null;
  paid_at: string;
  created_at?: string | null;
  billing_period_start: string | null;
  billing_period_end: string | null;
  stripe_invoice_id: string | null;
  stripe_subscription_id: string | null;
  stripe_motivo_da_fatura: string | null;
  estorna_pagamento_id: string | null;
}

interface ContratoStripe {
  plan_id: string;
  status: string;
  cycle: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean | null;
  stripe_subscription_id: string | null;
}

const COLUNAS_DO_PAGAMENTO =
  "id, gross_cents, currency, paid_at, created_at, billing_period_start, billing_period_end, stripe_invoice_id, stripe_subscription_id, stripe_motivo_da_fatura, estorna_pagamento_id";

async function ler<T>(consulta: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T | null> {
  const { data, error } = await consulta;
  if (error) throw new Error(error.message);
  return (data as T | null) ?? null;
}

async function lerLista<T>(consulta: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await consulta;
  if (error) throw new Error(error.message);
  return (data as T[] | null) ?? [];
}

function cicloValido(ciclo: string | null | undefined): CicloDoPlano {
  return ciclo === "semiannual" || ciclo === "yearly" ? ciclo : "monthly";
}

/** A moeda do e-mail a partir da do pagamento; o que não for dólar sai como Real (o padrão dos templates). */
function moedaDoEmail(moeda: string | null | undefined): MoedaDoEmail {
  return (moeda ?? "").toUpperCase() === "USD" ? "USD" : "BRL";
}

export function criarAvisosDeCobrancaStripeSobre(
  admin: SupabaseClient,
  deps: DepsDosGatilhosStripe = {},
): AvisosDeCobrancaStripe {
  const enfileirar = deps.enfileirar ?? ((entrada) => enfileirarEmailDeConta(entrada, admin));
  const agora = deps.agora ?? (() => new Date());

  const nomeDoPlano = async (id: string) =>
    (
      await ler<{ name: string; grace_days: number }>(
        admin.from("billing_plans").select("name, grace_days").eq("id", id).maybeSingle() as never,
      )
    ) ?? null;
  const contrato = (organizationId: string) =>
    ler<ContratoStripe>(
      admin
        .from("billing_contracts")
        .select("plan_id, status, cycle, current_period_end, cancel_at_period_end, stripe_subscription_id")
        .eq("organization_id", organizationId)
        .maybeSingle() as never,
    );
  const pagamento = (organizationId: string, id: string) =>
    ler<PagamentoStripe>(
      admin
        .from("billing_payments")
        .select(COLUNAS_DO_PAGAMENTO)
        .eq("id", id)
        .eq("organization_id", organizationId)
        .maybeSingle() as never,
    );
  /** Pagamentos que valem (não as linhas de estorno) da organização: a pergunta "já pagou?" e "primeira compra?". */
  const pagamentosQueValem = (organizationId: string) =>
    lerLista<PagamentoStripe>(
      admin
        .from("billing_payments")
        .select(COLUNAS_DO_PAGAMENTO)
        .eq("organization_id", organizationId)
        .is("estorna_pagamento_id", null)
        .order("created_at", { ascending: false })
        .limit(50) as never,
    );
  /** Pedido de assinatura pago no Asaas (histórico de quem migrou): quem já pagou um dia não é cliente novo. */
  const assinaturaPagaNoAsaas = async (organizationId: string) =>
    (
      await lerLista<{ id: string }>(
        admin
          .from("billing_orders")
          .select("id")
          .eq("organization_id", organizationId)
          .eq("tipo", "assinatura")
          .in("status", ["pago", "estornado"])
          .limit(1) as never,
      )
    ).length > 0;

  async function faturaPaga(organizationId: string, idDoPagamento: string): Promise<void> {
    const pago = await pagamento(organizationId, idDoPagamento);
    if (!pago?.stripe_invoice_id || !pago.billing_period_start || !pago.billing_period_end) return;
    const doContrato = await contrato(organizationId);
    if (!doContrato) return;
    const doPlano = await nomeDoPlano(doContrato.plan_id);
    if (!doPlano) return;

    const outros = (await pagamentosQueValem(organizationId)).filter((p) => p.id !== pago.id && p.billing_period_start);
    // A régua de `v_renovacao` do banco: fatura de ciclo com outro pagamento da MESMA assinatura.
    const renovacao =
      pago.stripe_motivo_da_fatura === "subscription_cycle" &&
      !!pago.stripe_subscription_id &&
      outros.some((p) => p.stripe_subscription_id === pago.stripe_subscription_id);
    const acessoAte = ultimoDiaDoPeriodo(doContrato.current_period_end ?? pago.billing_period_end).toISOString();

    if (!renovacao) {
      const primeiraCompra = outros.length === 0 && !(await assinaturaPagaNoAsaas(organizationId));
      await enfileirar({
        organizationId,
        emailId: "COB-02",
        chave: `fatura:${pago.stripe_invoice_id}`,
        destino: "admins",
        copiaParaOperador: true,
        dados: {
          plano: doPlano.name,
          ciclo: cicloValido(doContrato.cycle),
          forma: { tipo: "cartao" },
          acessoAte,
          primeiraCompra,
        },
      });
    }

    // Cupom de 100%: nada foi cobrado, não há recibo a dar.
    if (pago.gross_cents <= 0) return;
    await enfileirar({
      organizationId,
      emailId: "COB-03",
      chave: `pagamento:${pago.stripe_invoice_id}`,
      destino: "admins",
      copiaParaOperador: false,
      dados: {
        valor: pago.gross_cents,
        pagoEm: pago.paid_at,
        plano: doPlano.name,
        periodoInicio: pago.billing_period_start,
        periodoFim: ultimoDiaDoPeriodo(pago.billing_period_end).toISOString(),
        forma: { tipo: "cartao" },
        moeda: moedaDoEmail(pago.currency),
      },
    });
  }

  async function faturaNaoPaga(organizationId: string, fatura: NonNullable<EntradaDeAvisoStripe["fatura"]>): Promise<void> {
    const doContrato = await contrato(organizationId);
    if (!doContrato?.current_period_end || !doContrato.stripe_subscription_id) return;
    // O conferidor rodou dentro do evento: se ele suspendeu, o aviso é o de conta suspensa (o cron não o verá).
    if (doContrato.status === "suspensa") {
      await criarAvisoDeSuspensaoSobre(admin, { enfileirar })(organizationId);
      return;
    }
    if (doContrato.status !== "ativa" && doContrato.status !== "atrasada") return;
    const valor = fatura.valorDevidoCents;
    if (valor == null || valor <= 0 || (fatura.moeda ?? "").toUpperCase() !== "USD") return;

    const jaPagou = (await pagamentosQueValem(organizationId)).some((p) => p.billing_period_start);
    if (!jaPagou) return;

    const fimDoPeriodo = new Date(doContrato.current_period_end).getTime();
    if (fimDoPeriodo > agora().getTime() + MARGEM_DO_FIM_DO_PERIODO_MS) return;
    const doPlano = await nomeDoPlano(doContrato.plan_id);
    if (!doPlano) return;
    const fimDaCarencia = new Date(fimDoPeriodo + doPlano.grace_days * MS_POR_DIA);
    if (fimDaCarencia.getTime() <= agora().getTime()) return;

    await enfileirar({
      organizationId,
      emailId: "COB-05",
      chave: `pagamento:${fatura.id}`,
      destino: "admins",
      copiaParaOperador: true,
      dados: {
        plano: doPlano.name,
        valor,
        acessoAte: ultimoDiaDoPeriodo(fimDaCarencia).toISOString(),
        faturaUrl: null,
        moeda: "USD",
      },
    });
  }

  async function cancelamento(organizationId: string): Promise<void> {
    const doContrato = await contrato(organizationId);
    if (!doContrato?.cancel_at_period_end || !doContrato.current_period_end) return;
    if (doContrato.status !== "ativa" && doContrato.status !== "atrasada") return;
    if (new Date(doContrato.current_period_end).getTime() <= agora().getTime()) return;
    await criarAvisoDeCancelamentoSobre(admin, { enfileirar })({
      organizationId,
      // Só informativo no aviso (a chave é organização + período); aqui é a assinatura da Stripe.
      asaasSubscriptionId: doContrato.stripe_subscription_id ?? "",
    });
  }

  async function estorno(organizationId: string, idDaLinhaDeEstorno: string): Promise<void> {
    const devolvido = await pagamento(organizationId, idDaLinhaDeEstorno);
    if (!devolvido?.estorna_pagamento_id) return;
    const original = await pagamento(organizationId, devolvido.estorna_pagamento_id);
    if (!original?.stripe_invoice_id) return;
    const doContrato = await contrato(organizationId);
    const doPlano = doContrato ? await nomeDoPlano(doContrato.plan_id) : null;
    if (!doPlano) return;
    await enfileirar({
      organizationId,
      emailId: "COB-08",
      chave: `pagamento:${original.stripe_invoice_id}:estorno`,
      destino: "admins",
      copiaParaOperador: true,
      dados: {
        valor: devolvido.gross_cents,
        plano: doPlano.name,
        estornadoEm: devolvido.created_at ?? devolvido.paid_at,
        moeda: moedaDoEmail(devolvido.currency),
      },
    });
  }

  return {
    async aoAplicar(e) {
      if (e.resultado !== "aplicado" || !e.organizationId) return;
      try {
        if (e.tipo === "invoice.paid") {
          if (e.idDoPagamento) await faturaPaga(e.organizationId, e.idDoPagamento);
        } else if (e.tipo === "invoice.payment_failed") {
          if (e.fatura) await faturaNaoPaga(e.organizationId, e.fatura);
        } else if (e.tipo === "customer.subscription.updated" || e.tipo === "customer.subscription.deleted") {
          await cancelamento(e.organizationId);
        } else if (e.tipo === "charge.refunded" && e.alarme === "estorno_confirmado") {
          if (e.idDoPagamento) await estorno(e.organizationId, e.idDoPagamento);
        }
      } catch (erro) {
        // O efeito no banco já foi gravado: o aviso nunca desfaz nem muda a resposta do webhook.
        logger.warn("[email-de-cobranca] o gatilho da Stripe falhou", {
          organization_id: e.organizationId,
          evento: e.tipo,
          motivo: erro instanceof Error ? erro.message.replace(/\S+@\S+/g, "***").slice(0, 120) : "erro",
        });
      }
    },
  };
}
