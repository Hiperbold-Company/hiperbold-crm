import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * O total de uma proposta enviada vira o valor do negócio, a menos que ele já tenha venda registrada: aí
 * o valor é a soma das vendas (migration 1305) e a proposta não mexe.
 *
 * Devolve se o valor foi gravado: a linha do tempo só diz que o valor mudou quando mudou.
 */
export async function gravarValorDaPropostaNoNegocio(
  admin: SupabaseClient,
  alvo: { organizationId: string; leadId: string; totalCents: number },
): Promise<boolean> {
  const { data } = await admin
    .from("crm_leads")
    .update({ value_cents: alvo.totalCents })
    .eq("organization_id", alvo.organizationId)
    .eq("id", alvo.leadId)
    .eq("valor_pelas_vendas", false)
    .select("id");
  return (data?.length ?? 0) > 0;
}
