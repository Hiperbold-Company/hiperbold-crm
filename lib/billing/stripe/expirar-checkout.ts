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

import { logger } from "@/lib/logger";
import type { ModoDaChaveStripe } from "@/lib/stripe/comum";

import { codigoDoErro } from "./checkout";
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

/** O cliente e o modo pela chave da instalação, mesmo com a venda desligada; `null` sem chave válida. */
export async function stripeDaInstalacao(): Promise<StripeParaExpirar | null> {
  // Import tardio: `./config` lê `@/lib/env`, e este módulo está no grafo do worker. Só carrega com sessão aberta.
  const { configDaChaveStripePlanos } = await import("./config");
  const config = configDaChaveStripePlanos();
  if (!config.habilitado) return null;
  return { cliente: criarClienteStripePlanos({ chave: config.chave }), modo: config.modo };
}

/** O desfecho de expirar as sessões abertas: todas expiradas, alguma já paga, ou não deu para confirmar. */
export type DesfechoDaExpiracao = "expiradas" | "paga" | "falhou";

/**
 * Expira na Stripe cada sessão aberta da organização e a encerra no banco. `expiradas` só quando TODAS ficaram
 * confirmadas como expiradas. `paga`: a Stripe disse que a sessão já foi paga; ela é marcada `concluida_em` e
 * passa a valer como assinatura (`checkout_stripe_pago`). `falhou`: rede ou Stripe fora, sessão de outro modo de
 * chave (teste x produção), chave da Stripe ausente ou erro do banco; a sessão continua pagável. Nunca lança.
 */
export async function expirarCheckoutsStripeAbertos(
  admin: SupabaseClient,
  organizationId: string,
  stripe?: StripeParaExpirar | null,
): Promise<DesfechoDaExpiracao> {
  let sessaoId: string | null = null;
  try {
    const { data, error } = await admin.rpc("fn_billing_stripe_sessoes_checkout_abertas" as never, { p_org: organizationId } as never);
    if (error) {
      logger.warn("stripe_checkout_abertos_leitura_falhou", { organizationId, codigo: (error as { code?: string }).code ?? "" });
      return "falhou";
    }
    const abertas = (Array.isArray(data) ? data : []) as Array<{ stripe_session_id: string; modo: string }>;
    if (abertas.length === 0) return "expiradas";
    const quem = stripe === undefined ? await stripeDaInstalacao() : stripe;
    if (!quem) {
      logger.warn("stripe_checkout_expirar_sem_chave", { organizationId, sessaoId: abertas[0]?.stripe_session_id ?? null });
      return "falhou";
    }
    for (const s of abertas) {
      sessaoId = s.stripe_session_id;
      if (s.modo !== quem.modo) {
        logger.warn("stripe_checkout_expirar_outro_modo", { organizationId, sessaoId, modo: s.modo });
        return "falhou";
      }
      if ((await quem.cliente.expirarSessaoDeCheckout(s.stripe_session_id)) === "concluida") {
        logger.warn("stripe_checkout_ja_pago_na_troca_de_pais", { organizationId, sessaoId });
        const { error: e } = await admin.rpc("fn_billing_stripe_marcar_sessao_concluida" as never, { p_org: organizationId, p_sessao: sessaoId } as never);
        if (e) logger.warn("stripe_checkout_marcar_concluida_falhou", { organizationId, sessaoId, codigo: (e as { code?: string }).code ?? "" });
        return "paga";
      }
      await encerrarSessaoDeCheckout(admin, organizationId, s.stripe_session_id);
    }
    return "expiradas";
  } catch (e) {
    logger.warn("stripe_checkout_expirar_falhou", { organizationId, sessaoId, codigo: codigoDoErro(e) });
    return "falhou";
  }
}
