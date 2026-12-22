import type { SupabaseClient } from "@supabase/supabase-js";

import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { registraFalhaDeAtividade } from "@/lib/leads/activity-write-failure";

/** O valor do negócio como o banco o guarda, depois de o gatilho das vendas refazer a soma. */
export async function valorDoNegocioDepoisDaVenda(
  db: SupabaseClient,
  organizationId: string,
  leadId: string,
): Promise<number | null> {
  const { data } = await db
    .from("crm_leads")
    .select("value_cents")
    .eq("organization_id", organizationId)
    .eq("id", leadId)
    .maybeSingle();
  return (data as { value_cents: number | null } | null)?.value_cents ?? null;
}

/**
 * "Venda registrada/excluída" na linha do tempo do negócio. Nunca leva o valor nem a observação: a linha
 * vai junto em captura e exportação, e o valor mora no `api_audit_log` (mesma régua dos produtos).
 */
export async function registrarAtividadeDeVenda(
  supabase: SupabaseClient,
  input: {
    tipo: "lead_sale_registered" | "lead_sale_removed";
    organizationId: string;
    leadId: string;
    contactId: string | null;
    userId: string;
    vendaId: string;
    data: string;
    requestId: string;
  },
): Promise<void> {
  const [ano, mes, dia] = input.data.split("-");
  const resultado = await emitLeadActivity(supabase, {
    organizationId: input.organizationId,
    leadId: input.leadId,
    contactId: input.contactId,
    type: input.tipo,
    sourceModule: "crm",
    sourceId: input.vendaId,
    actor: { type: "user", id: input.userId },
    reason: `${input.tipo === "lead_sale_registered" ? "Registrou" : "Excluiu"} a venda de ${dia}/${mes}/${ano}`,
    payload: { venda_id: input.vendaId, data: input.data },
  });
  if (!resultado.ok) {
    await registraFalhaDeAtividade(supabase, {
      organizationId: input.organizationId,
      leadId: input.leadId,
      tipo: input.tipo,
      origem: "leads/[id]/vendas",
      erro: resultado.error,
      requestId: input.requestId,
    });
  }
}
