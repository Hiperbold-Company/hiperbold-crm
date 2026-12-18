/**
 * 1268 (D-254): a Checkout Session da Stripe dos planos segue pagável por 31 a 41 min depois de criada, e a trava
 * de troca de gateway a conta (`checkout_stripe_aberto`). Trocar o país com uma sessão aberta só segue depois de
 * expirá-la NA STRIPE (`POST /v1/checkout/sessions/{id}/expire`): sem isso o cliente pagava o Pix do Asaas e,
 * em outra aba, concluía a Stripe (cobrança em dobro e assinatura renovando).
 *
 * Sem `server-only` de propósito: `lib/organizacao/configuracao.ts` usa este módulo e é alcançado pelo worker
 * (tsx, fora do Next), onde `server-only` derruba o boot. Só recebe o cliente admin por parâmetro.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { ModoDaChaveStripe } from "@/lib/stripe/comum";

import { criarClienteStripePlanos, type ClienteStripePlanos } from "./cliente";

/** `fn_billing_stripe_encerrar_sessao_checkout`: só depois de a Stripe confirmar a sessão expirada. Lança no erro. */
export async function encerrarSessaoDeCheckout(admin: SupabaseClient, organizationId: string, sessaoId: string): Promise<void> {
  const { error } = await admin.rpc("fn_billing_stripe_encerrar_sessao_checkout" as never, { p_org: organizationId, p_sessao: sessaoId } as never);
  if (error) throw new Error(`fn_billing_stripe_encerrar_sessao_checkout: ${(error as { code?: string }).code ?? ""}`);
}

/** A Stripe que expira a sessão. Injetável só para teste; padrão: a chave da instalação (`configDaChaveStripePlanos`). */
export interface StripeParaExpirar {
  cliente: ClienteStripePlanos;
  modo: ModoDaChaveStripe;
}

async function stripeDaInstalacao(): Promise<StripeParaExpirar | null> {
  // Import tardio: `./config` lê `@/lib/env`, e este módulo está no grafo do worker. Só carrega com sessão aberta.
  const { configDaChaveStripePlanos } = await import("./config");
  const config = configDaChaveStripePlanos();
  if (!config.habilitado) return null;
  return { cliente: criarClienteStripePlanos({ chave: config.chave }), modo: config.modo };
}

/**
 * Expira na Stripe cada sessão aberta da organização e a encerra no banco. `true` só quando TODAS ficaram
 * confirmadas como expiradas; qualquer outra coisa é `false` e quem chama recusa a troca: sessão já paga
 * (`concluida`), falha de rede ou da Stripe, sessão de outro modo de chave (teste x produção) ou chave da Stripe
 * ausente. Nunca lança.
 */
export async function expirarCheckoutsStripeAbertos(
  admin: SupabaseClient,
  organizationId: string,
  stripe?: StripeParaExpirar | null,
): Promise<boolean> {
  try {
    const { data, error } = await admin.rpc("fn_billing_stripe_sessoes_checkout_abertas" as never, { p_org: organizationId } as never);
    if (error) return false;
    const abertas = (Array.isArray(data) ? data : []) as Array<{ stripe_session_id: string; modo: string }>;
    if (abertas.length === 0) return true;
    const quem = stripe === undefined ? await stripeDaInstalacao() : stripe;
    if (!quem) return false;
    for (const s of abertas) {
      if (s.modo !== quem.modo) return false;
      if ((await quem.cliente.expirarSessaoDeCheckout(s.stripe_session_id)) !== "expirada") return false;
      await encerrarSessaoDeCheckout(admin, organizationId, s.stripe_session_id);
    }
    return true;
  } catch {
    return false;
  }
}
