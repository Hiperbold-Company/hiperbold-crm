import "server-only";

/**
 * O pagamento que o banco RECUSA porque a exclusão dos dados da empresa já começou (`billing_org_em_exclusao`,
 * migration 0964): o cliente pagou e nada foi reativado. A recusa desfaz a transação do pagamento, então o aviso ao
 * administrador (`/admin/sistema/falhas-do-plano`) é gravado aqui, fora dela, por quem chamou a função do banco. Esse
 * aviso é apagado junto com a empresa quando a exclusão termina; a linha de auditoria fica, com o id em `resource_id`.
 * O gateway reentrega o mesmo evento e manda mais de um evento por pagamento: cada PAGAMENTO é gravado uma vez só
 * (pelo evento, quando o gateway não diz o pagamento).
 *
 * Nunca lança e não muda a resposta ao gateway: quem chama segue tratando o erro como antes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";

const CODIGO_DA_RECUSA = "billing_org_em_exclusao";
export const GATILHO_PAGAMENTO_EM_EXCLUSAO = "pagamento_com_exclusao_em_andamento";
const ACAO_DE_AUDITORIA = "org.payment_refused_during_deletion" as const;

type Origem = { pagamentoId: string | null } & (
  | { gateway: "asaas"; ambiente: string; cliente: string | null }
  | { gateway: "stripe"; modo: string; cliente: string | null }
);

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
    logger.error("pagamento_com_exclusao_em_andamento", { gateway: origem.gateway, eventoId, organizationId });
    if (error || !organizationId) return;
    // Um não depende do outro: o aviso que falha não impede a auditoria.
    await Promise.all([gravarAviso(admin, origem, organizationId, eventoId), gravarAuditoria(admin, origem, organizationId, eventoId)]);
  } catch (err) {
    registrarFalha(eventoId, err);
  }
}

async function gravarAviso(admin: SupabaseClient, origem: Origem, organizationId: string, eventoId: string): Promise<void> {
  try {
    const linha = {
      organization_id: organizationId,
      gatilho: GATILHO_PAGAMENTO_EM_EXCLUSAO,
      falha: `A empresa pagou com a exclusão dos dados em andamento e o pagamento não foi aplicado (${origem.gateway === "asaas" ? "Asaas" : "Stripe"}, ${origem.pagamentoId ? `pagamento ${origem.pagamentoId}` : `evento ${eventoId}`}). Confira a cobrança e fale com o cliente.`,
    };
    // Leitura que falha não impede gravar: aviso repetido é melhor que aviso perdido.
    const { data: jaExiste } = await admin
      .from("billing_trigger_alarmes")
      .select("id")
      .eq("organization_id", linha.organization_id)
      .eq("gatilho", linha.gatilho)
      .eq("falha", linha.falha)
      .limit(1);
    if (jaExiste?.length) return;
    const { error } = await admin.from("billing_trigger_alarmes").insert(linha);
    if (error) throw new Error(error.code);
  } catch (err) {
    registrarFalha(eventoId, err);
  }
}

async function gravarAuditoria(admin: SupabaseClient, origem: Origem, organizationId: string, eventoId: string): Promise<void> {
  try {
    const [chave, valor] = origem.pagamentoId ? ["pagamento_id", origem.pagamentoId] : ["evento_id", eventoId];
    const { data: jaExiste } = await admin
      .from("api_audit_log")
      .select("id")
      .eq("resource_type", "organization")
      .eq("resource_id", organizationId)
      .eq("action", ACAO_DE_AUDITORIA)
      .eq(`metadata->>${chave}`, valor)
      .limit(1);
    if (jaExiste?.length) return;
    await audit({
      action: ACAO_DE_AUDITORIA,
      organizationId,
      resourceType: "organization",
      resourceId: organizationId,
      bypassedRls: true,
      metadata: { organization_id: organizationId, gateway: origem.gateway, evento_id: eventoId, pagamento_id: origem.pagamentoId },
    });
  } catch (err) {
    registrarFalha(eventoId, err);
  }
}

function registrarFalha(eventoId: string, err: unknown): void {
  logger.error("pagamento_com_exclusao_aviso_falhou", { eventoId, erro: err instanceof Error ? err.message.slice(0, 120) : "erro" });
}
