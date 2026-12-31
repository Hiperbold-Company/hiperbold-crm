import "server-only";

/**
 * O pagamento que o banco RECUSA porque a exclusão dos dados da empresa já começou (`billing_org_em_exclusao`,
 * migration 0964): o cliente pagou e nada foi reativado. A recusa desfaz a transação do pagamento, então o aviso ao
 * administrador (`/admin/sistema/falhas-do-plano`) é gravado aqui, fora dela, por quem chamou a função do banco.
 *
 * Nunca lança e não muda a resposta ao gateway: quem chama segue tratando o erro como antes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

const CODIGO_DA_RECUSA = "billing_org_em_exclusao";
export const GATILHO_PAGAMENTO_EM_EXCLUSAO = "pagamento_com_exclusao_em_andamento";

type Origem =
  | { gateway: "asaas"; ambiente: string; cliente: string | null }
  | { gateway: "stripe"; modo: string; cliente: string | null };

export function recusadoPorExclusao(erro: string | null | undefined): boolean {
  return erro?.includes(CODIGO_DA_RECUSA) ?? false;
}

export async function avisarPagamentoEmExclusao(admin: SupabaseClient, origem: Origem, eventoId: string): Promise<void> {
  try {
    const { data, error } = await (origem.gateway === "asaas"
      ? admin
          .from("billing_customers")
          .select("organization_id")
          .eq("ambiente", origem.ambiente)
          .eq("asaas_customer_id", origem.cliente ?? "")
          .maybeSingle()
      : admin
          .from("billing_stripe_clientes")
          .select("organization_id")
          .eq("modo", origem.modo)
          .eq("stripe_customer_id", origem.cliente ?? "")
          .maybeSingle());
    const organizationId = (data as { organization_id: string } | null)?.organization_id ?? null;
    // O log fica mesmo que a organização (e com ela o aviso gravado) seja apagada em seguida.
    logger.error("pagamento_com_exclusao_em_andamento", { gateway: origem.gateway, eventoId, organizationId });
    if (error || !organizationId) return;
    const { error: erroDoAviso } = await admin.from("billing_trigger_alarmes").insert({
      organization_id: organizationId,
      gatilho: GATILHO_PAGAMENTO_EM_EXCLUSAO,
      falha: `A empresa pagou com a exclusão dos dados em andamento e o pagamento não foi aplicado (${origem.gateway === "asaas" ? "Asaas" : "Stripe"}, evento ${eventoId}). Confira a cobrança e fale com o cliente.`,
    });
    if (erroDoAviso) logger.error("pagamento_com_exclusao_aviso_falhou", { eventoId, codigo: erroDoAviso.code });
  } catch (err) {
    logger.error("pagamento_com_exclusao_aviso_falhou", { eventoId, erro: err instanceof Error ? err.name : "erro" });
  }
}
