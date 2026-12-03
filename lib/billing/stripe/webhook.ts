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
 */
import { z } from "zod";

import { assinaturaStripeValida, type ModoDaChaveStripe } from "@/lib/stripe/comum";

import type { AssinaturaDaStripe } from "./cliente";

export const EVENTOS_DOS_PLANOS = [
  "checkout.session.completed",
  "invoice.paid",
  "invoice.payment_failed",
  "customer.subscription.updated",
  "customer.subscription.deleted",
] as const;

const id = z.union([z.string(), z.object({ id: z.string() })]).transform((v) => (typeof v === "string" ? v : v.id));

const eventoSchema = z.object({
  id: z.string().regex(/^evt_[A-Za-z0-9]{1,128}$/),
  type: z.string().min(1).max(100),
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
  currency: z.string().nullish(),
  parent: z
    .object({ subscription_details: z.object({ subscription: id.nullish() }).nullish() })
    .nullish(),
});

const assinaturaPonteiroSchema = z.object({ id: z.string() });

export interface EventoDaStripe {
  id: string;
  tipo: string;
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
  return { id: lido.data.id, tipo: lido.data.type, objeto: lido.data.data.object };
}

export interface DadosDoEvento {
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
  moeda?: string;
}

/** O que a assinatura relida diz, no formato de `fn_billing_stripe_aplicar_evento`. Pura. */
export function dadosDaAssinatura(a: AssinaturaDaStripe): DadosDoEvento {
  const item = a.items.data[0]!;
  const meta = a.metadata ?? {};
  return {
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
export function ponteirosDoEvento(e: EventoDaStripe): { subscription: string | null; customer: string | null; fatura?: { id: string; valorCents: number; moeda: string } } {
  if (e.tipo === "checkout.session.completed") {
    const s = sessaoSchema.safeParse(e.objeto);
    if (!s.success || s.data.mode !== "subscription") return { subscription: null, customer: null };
    return { subscription: s.data.subscription ?? null, customer: s.data.customer ?? null };
  }
  if (e.tipo === "invoice.paid" || e.tipo === "invoice.payment_failed") {
    const f = faturaSchema.safeParse(e.objeto);
    if (!f.success) return { subscription: null, customer: null };
    return {
      subscription: f.data.parent?.subscription_details?.subscription ?? null,
      customer: f.data.customer ?? null,
      fatura: { id: f.data.id, valorCents: f.data.amount_paid ?? 0, moeda: (f.data.currency ?? "").toUpperCase() },
    };
  }
  if (e.tipo === "customer.subscription.updated" || e.tipo === "customer.subscription.deleted") {
    const s = assinaturaPonteiroSchema.safeParse(e.objeto);
    return { subscription: s.success ? s.data.id : null, customer: null };
  }
  return { subscription: null, customer: null };
}

export interface DependenciasDoWebhook {
  modo: ModoDaChaveStripe;
  lerAssinatura: (id: string) => Promise<AssinaturaDaStripe>;
  aplicar: (
    eventId: string,
    tipo: string,
    modo: ModoDaChaveStripe,
    dados: DadosDoEvento,
  ) => Promise<{ resultado: string; organization_id: string | null; alarme?: string | null }>;
}

/** Relê a assinatura e aplica. Erro da Stripe ou do banco PROPAGA: a rota responde 500 e a Stripe reentrega. */
export async function processarEventoStripe(deps: DependenciasDoWebhook, e: EventoDaStripe) {
  if (!(EVENTOS_DOS_PLANOS as readonly string[]).includes(e.tipo)) {
    return deps.aplicar(e.id, e.tipo, deps.modo, {});
  }
  const p = ponteirosDoEvento(e);
  let dados: DadosDoEvento = {};
  if (p.subscription) {
    dados = dadosDaAssinatura(await deps.lerAssinatura(p.subscription));
    // O customer do evento não pode divergir do da assinatura relida.
    if (p.customer && p.customer !== dados.customer) dados = { ...dados, customer: undefined };
  }
  if (e.tipo === "invoice.paid" && p.fatura) {
    dados = { ...dados, invoice_id: p.fatura.id, valor_cents: p.fatura.valorCents, moeda: p.fatura.moeda };
  }
  return deps.aplicar(e.id, e.tipo, deps.modo, dados);
}
