import "server-only";

/**
 * Leituras e escritas da Stripe dos planos no banco (service_role). Toda
 * consulta filtra `organization_id` vindo da sessão de quem chamou (a rota),
 * nunca do corpo. A escrita é só por função (`fn_billing_stripe_*`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { ModoDaChaveStripe } from "@/lib/stripe/comum";

import type { ContratoParaStripe, DbDaStripePlanos, PlanoEmDolar } from "./checkout";

interface LinhaDoPlano {
  id: string;
  code: string;
  name: string;
  price_monthly_usd_cents: number | null;
  price_semiannual_usd_cents: number | null;
  price_yearly_usd_cents: number | null;
}

const COLUNAS_DO_PLANO = "id, code, name, price_monthly_usd_cents, price_semiannual_usd_cents, price_yearly_usd_cents";

export function planoEmDolarDaLinha(l: LinhaDoPlano): PlanoEmDolar {
  return {
    id: l.id,
    code: l.code,
    name: l.name,
    usd: { monthly: l.price_monthly_usd_cents, semiannual: l.price_semiannual_usd_cents, yearly: l.price_yearly_usd_cents },
  };
}

/** Planos ativos e à venda, do mais barato (BRL) ao mais caro. Lança no erro: quem chama decide. */
export async function planosAVendaEmDolar(admin: SupabaseClient): Promise<PlanoEmDolar[]> {
  const { data, error } = await admin
    .from("billing_plans")
    .select(COLUNAS_DO_PLANO)
    .eq("active", true)
    .eq("for_sale", true)
    .order("price_monthly_cents", { ascending: true });
  if (error) throw new Error(`ler billing_plans (usd): ${error.code ?? ""}`);
  return ((data ?? []) as unknown as LinhaDoPlano[]).map(planoEmDolarDaLinha);
}

export interface EstadoStripeDoContrato {
  status: string;
  gateway: string | null;
  planCode: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  stripeSubscriptionId: string | null;
  stripeEncerradaEm: string | null;
}

export async function estadoStripeDoContrato(admin: SupabaseClient, organizationId: string): Promise<EstadoStripeDoContrato | null> {
  const { data, error } = await admin
    .from("billing_contracts")
    .select("status, gateway, current_period_end, cancel_at_period_end, stripe_subscription_id, stripe_assinatura_encerrada_em, billing_plans(code)")
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) throw new Error(`ler billing_contracts (stripe): ${error.code ?? ""}`);
  if (!data) return null;
  const l = data as unknown as {
    status: string;
    gateway: string | null;
    current_period_end: string | null;
    cancel_at_period_end: boolean | null;
    stripe_subscription_id: string | null;
    stripe_assinatura_encerrada_em: string | null;
    billing_plans: { code: string } | null;
  };
  return {
    status: l.status,
    gateway: l.gateway,
    planCode: l.billing_plans?.code ?? null,
    currentPeriodEnd: l.current_period_end,
    cancelAtPeriodEnd: Boolean(l.cancel_at_period_end),
    stripeSubscriptionId: l.stripe_subscription_id,
    stripeEncerradaEm: l.stripe_assinatura_encerrada_em,
  };
}

export async function clienteStripeDaOrganizacao(
  admin: SupabaseClient,
  organizationId: string,
  modo: ModoDaChaveStripe,
): Promise<string | null> {
  const { data, error } = await admin
    .from("billing_stripe_clientes")
    .select("stripe_customer_id")
    .eq("organization_id", organizationId)
    .eq("modo", modo)
    .maybeSingle();
  if (error) throw new Error(`ler billing_stripe_clientes: ${error.code ?? ""}`);
  return (data as { stripe_customer_id: string } | null)?.stripe_customer_id ?? null;
}

export function dbDaStripePlanos(admin: SupabaseClient): DbDaStripePlanos {
  return {
    async lerPlanoAVenda(code) {
      const { data, error } = await admin
        .from("billing_plans")
        .select(COLUNAS_DO_PLANO)
        .eq("code", code)
        .eq("active", true)
        .eq("for_sale", true)
        .maybeSingle();
      if (error) throw new Error(`ler plano (usd): ${error.code ?? ""}`);
      return data ? planoEmDolarDaLinha(data as unknown as LinhaDoPlano) : null;
    },
    async lerContrato(organizationId): Promise<ContratoParaStripe | null> {
      const { data, error } = await admin
        .from("billing_contracts")
        .select("stripe_subscription_id, stripe_assinatura_encerrada_em, asaas_subscription_id, asaas_assinatura_encerrada_em")
        .eq("organization_id", organizationId)
        .maybeSingle();
      if (error) throw new Error(`ler contrato (stripe): ${error.code ?? ""}`);
      if (!data) return null;
      const l = data as Record<string, string | null>;
      return {
        stripeSubscriptionId: l.stripe_subscription_id ?? null,
        stripeEncerradaEm: l.stripe_assinatura_encerrada_em ?? null,
        asaasSubscriptionId: l.asaas_subscription_id ?? null,
        asaasEncerradaEm: l.asaas_assinatura_encerrada_em ?? null,
      };
    },
    lerCliente: (organizationId, modo) => clienteStripeDaOrganizacao(admin, organizationId, modo),
    async vincularCliente(organizationId, modo, customer, actorId) {
      const { data, error } = await admin.rpc("fn_billing_stripe_vincular_cliente", {
        p_org: organizationId,
        p_modo: modo,
        p_customer: customer,
        p_actor: actorId,
      });
      if (error || typeof data !== "string") throw new Error(`fn_billing_stripe_vincular_cliente: ${error?.code ?? ""}`);
      return data;
    },
    async nomeDaOrganizacao(organizationId) {
      const { data } = await admin.from("organizations").select("name").eq("id", organizationId).maybeSingle();
      return (data as { name?: string } | null)?.name?.trim() || organizationId;
    },
  };
}
