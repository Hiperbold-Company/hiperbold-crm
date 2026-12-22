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
 * O valor do fechamento que o banco gravou JUNTO com a venda (gatilho da 1305), ou `null`. As duas linhas
 * nascem na mesma transação, por isso o mesmo `created_at`: é o que separa "gravou agora" de "já havia".
 */
export async function fechamentoGravadoJunto(
  db: SupabaseClient,
  organizationId: string,
  leadId: string,
  criadaEm: string,
): Promise<{ valor_cents: number; data: string } | null> {
  const { data } = await db
    .from("crm_lead_vendas")
    .select("valor_cents, data")
    .eq("organization_id", organizationId)
    .eq("lead_id", leadId)
    .eq("do_fechamento", true)
    .eq("created_at", criadaEm)
    .maybeSingle();
  return (data as { valor_cents: number; data: string } | null) ?? null;
}

/**
 * O que já ficou registrado de uma venda. Serve à nova tentativa de um registro cuja resposta se perdeu:
 * completa o que faltou sem repetir o que há. Leitura que falha conta como ausente: sobra é melhor que falta.
 */
export async function rastroDaVenda(
  admin: SupabaseClient,
  organizationId: string,
  leadId: string,
  vendaId: string,
): Promise<{ atividade: boolean; auditoria: boolean }> {
  const [atividade, auditoria] = await Promise.all([
    admin
      .from("crm_lead_activities")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("lead_id", leadId)
      .eq("type", "lead_sale_registered")
      .eq("source_id", vendaId)
      .limit(1)
      .maybeSingle(),
    admin
      .from("api_audit_log")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("resource_type", "crm_lead")
      .eq("resource_id", leadId)
      .eq("action", "lead.sale_registered")
      .eq("metadata->>venda_id", vendaId)
      .limit(1)
      .maybeSingle(),
  ]);
  return { atividade: atividade.data !== null, auditoria: auditoria.data !== null };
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
