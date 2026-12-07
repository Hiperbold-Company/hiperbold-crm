/**
 * Sem `server-only` de propósito: `lib/organizacao/configuracao.ts` usa esta função e é alcançado pelo worker
 * (tsx, fora do Next), onde `server-only` derruba o boot. Só recebe o cliente admin por parâmetro.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * O que impede a organização de mudar de gateway (trocar o país, abrir o checkout da Stripe):
 * `fn_billing_impedimento_de_troca_de_gateway` (1130). Assinatura viva, período pago vigente (a régua do
 * Asaas) ou pedido de assinatura do Asaas com cobrança em aberto; `null` quando nada impede. Lança no erro.
 */
export async function impedimentoDeTrocaDeGateway(admin: SupabaseClient, organizationId: string): Promise<string | null> {
  const { data, error } = await admin.rpc("fn_billing_impedimento_de_troca_de_gateway" as never, { p_org: organizationId } as never);
  if (error) throw new Error(`fn_billing_impedimento_de_troca_de_gateway: ${(error as { code?: string }).code ?? ""}`);
  return typeof data === "string" && data !== "" ? data : null;
}
