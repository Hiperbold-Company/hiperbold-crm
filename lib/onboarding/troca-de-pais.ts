/**
 * A troca de país no onboarding — uma regra só para as duas portas que a fazem:
 * as boas-vindas (`acceptWelcome`) e o passo de pagamento (`escolherPaisDoOnboarding`,
 * para a instalação em que o cliente paga antes e as boas-vindas não aparecem).
 *
 * O país decide a moeda da assinatura (Estados Unidos pela Stripe, em dólar; o
 * resto pelo Asaas, em real). Por isso, nesta ordem:
 *
 *  1. empresa já configurada (`onboarded_at` preenchido) não troca nada por aqui:
 *     é `org_ja_configurada`, e a aba antiga segue o redirecionamento do #2146
 *     em vez de ver o aviso de país;
 *  2. o MESMO país (nulo e BR são iguais) não é troca: nada a gravar, sem
 *     consultar a trava e sem regravar uma moeda que a empresa ajustou;
 *  3. a troca passa pela trava de Configurações › Empresa (`recusaDaTrocaDePais`):
 *     assinatura viva, período pago ou cobrança em aberto recusam;
 *  4. a moeda sai do país (`moedaDoPais`); país sem moeda servida não toca nela.
 *
 * Aqui só se DECIDE: quem chama grava país e moeda por `patchOnboardingState`
 * com `soNoWizard`, que repete a guarda do item 1 no próprio UPDATE
 * (`.is("onboarded_at", null)`), contra a corrida com outra aba.
 *
 * Quem chama já validou o país (`paisDoOnboardingSchema`) e a autorização
 * (`requireOnboardingCtx`: admin, MFA, sem acompanhamento de suporte).
 */
import { moedaDoPais } from "@/lib/auth/perfil-da-empresa-nova";
import { paisNormalizado } from "@/lib/billing/stripe/provedor";
import type { MoedaServida } from "@/lib/money";
import {
  ERRO_PAIS_COM_ASSINATURA_VIVA,
  ERRO_PAIS_COM_CHECKOUT_STRIPE_ABERTO,
  recusaDaTrocaDePais,
} from "@/lib/organizacao/configuracao";
import type { createAdminClient } from "@/lib/supabase/admin";

export interface TrocaDePais {
  country: string;
  currency?: MoedaServida;
}

export type DecisaoDoPaisNoOnboarding =
  | { ok: true; troca: TrocaDePais | null }
  | {
      ok: false;
      error: "org_ja_configurada" | "pais_com_assinatura_viva" | "pais_com_checkout_stripe_aberto" | "db_error";
      details?: string;
    };

export async function decidirTrocaDePaisNoOnboarding(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  paisPedido: string,
): Promise<DecisaoDoPaisNoOnboarding> {
  const { data, error } = await admin
    .from("organizations")
    .select("country, onboarded_at")
    .eq("id", organizationId)
    .maybeSingle();
  if (error) return { ok: false, error: "db_error", details: error.message };
  const linha = data as { country?: string | null; onboarded_at?: string | null } | null;
  if (linha?.onboarded_at) return { ok: false, error: "org_ja_configurada" };
  if (paisNormalizado(linha?.country ?? null) === paisNormalizado(paisPedido)) return { ok: true, troca: null };

  const recusa = await recusaDaTrocaDePais(admin, organizationId, paisPedido);
  if (recusa && !recusa.ok) {
    return recusa.error === ERRO_PAIS_COM_ASSINATURA_VIVA
      ? { ok: false, error: "pais_com_assinatura_viva" }
      : recusa.error === ERRO_PAIS_COM_CHECKOUT_STRIPE_ABERTO
        ? { ok: false, error: "pais_com_checkout_stripe_aberto" }
        : { ok: false, error: "db_error", details: recusa.error };
  }
  const currency = moedaDoPais(paisPedido);
  return { ok: true, troca: { country: paisPedido, ...(currency ? { currency } : {}) } };
}
