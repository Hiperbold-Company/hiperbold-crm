/**
 * Sem `server-only` de propósito: `lib/organizacao/configuracao.ts` usa esta função e é alcançado pelo worker
 * (tsx, fora do Next), onde `server-only` derruba o boot. Só recebe o cliente admin por parâmetro.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * 1268 (D-254): o código da trava quando SÓ uma Checkout Session da Stripe ainda pagável impede. Vem por último
 * na função: o checkout da Stripe (mesmo gateway) o ignora; a troca de país expira a sessão na Stripe e relê.
 */
export const IMPEDIMENTO_CHECKOUT_STRIPE_ABERTO = "checkout_stripe_aberto";

/**
 * 1268 (D-254): a Stripe respondeu que a sessão já foi paga (`concluida_em`). Vale como assinatura até o webhook
 * gravá-la (aí a trava devolve `assinatura_viva` antes), com teto de 24 h no banco.
 */
export const IMPEDIMENTO_CHECKOUT_STRIPE_PAGO = "checkout_stripe_pago";

/**
 * O que impede a organização de mudar de gateway (trocar o país, abrir o checkout da Stripe):
 * `fn_billing_impedimento_de_troca_de_gateway` (1130). Assinatura viva, período pago vigente (a régua do
 * Asaas), pedido de assinatura do Asaas com cobrança em aberto ou, por último, checkout da Stripe aberto
 * (`IMPEDIMENTO_CHECKOUT_STRIPE_ABERTO`, 1268); `null` quando nada impede. Lança no erro.
 */
export async function impedimentoDeTrocaDeGateway(admin: SupabaseClient, organizationId: string): Promise<string | null> {
  const { data, error } = await admin.rpc("fn_billing_impedimento_de_troca_de_gateway" as never, { p_org: organizationId } as never);
  if (error) throw new Error(`fn_billing_impedimento_de_troca_de_gateway: ${(error as { code?: string }).code ?? ""}`);
  return typeof data === "string" && data !== "" ? data : null;
}
