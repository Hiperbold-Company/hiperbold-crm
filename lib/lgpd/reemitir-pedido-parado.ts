/**
 * O pedido de exclusão que o webhook gravou e cujo evento não saiu.
 *
 * O webhook da Nuvemshop grava o pedido e depois emite `lgpd.redact_received`. Se a emissão
 * falha, a loja já recebeu 200 e não reentrega: o pedido fica em `received` sem ninguém para
 * processá-lo. Esta varredura emite de novo, com o mesmo conteúdo.
 *
 * Só exclusão vinda da loja. O pedido de DADOS em `received` espera a aprovação de uma
 * pessoa, e emitir por ela mandaria o arquivo ao titular sem conferência. O pedido da loja
 * que trocou de empresa também espera uma pessoa.
 *
 * Não duplica: pula o pedido que já tem evento na fila. E, se duas rodadas se cruzarem, o
 * worker reivindica o pedido pelo status e só uma execução o assume.
 */
import { logger } from "@/lib/logger";
import type { createAdminClient } from "@/lib/supabase/admin";
import { lojaTrocouDeEmpresa, type LgpdRequest } from "@/lib/lgpd/types";

const PARADO_HA_MS = 30 * 60 * 1000;
const TETO_POR_RODADA = 200;
const EVENTO = "lgpd.redact_received";

type Pedido = Pick<
  LgpdRequest,
  | "id"
  | "organization_id"
  | "scope"
  | "emergency"
  | "contact_id"
  | "external_customer_id"
  | "request_payload"
  | "error_message"
>;

export async function reemitirPedidosParados(
  admin: ReturnType<typeof createAdminClient>,
  agora: Date,
): Promise<{ reemitidos: number; falhas: number }> {
  // Varredura da plataforma: a organização de cada linha vem do próprio pedido.
  const { data, error } = await admin
    .from("lgpd_requests")
    .select("id, organization_id, scope, emergency, contact_id, external_customer_id, request_payload, error_message")
    .eq("status", "received")
    .eq("source", "nuvemshop")
    .in("request_type", ["redact", "store_redact"])
    .lt("received_at", new Date(agora.getTime() - PARADO_HA_MS).toISOString())
    .order("received_at", { ascending: true })
    .limit(TETO_POR_RODADA);
  if (error) {
    logger.error("[lgpd-reemitir] leitura dos pedidos parados falhou", { error: error.message });
    return { reemitidos: 0, falhas: 1 };
  }

  let reemitidos = 0;
  let falhas = 0;
  for (const pedido of (data ?? []) as unknown as Pedido[]) {
    if (lojaTrocouDeEmpresa(pedido)) continue;

    const { data: naFila, error: erroDaFila } = await admin
      .from("event_log")
      .select("id")
      .eq("organization_id", pedido.organization_id)
      .eq("event_type", EVENTO)
      .eq("entity_kind", "lgpd_request")
      .eq("entity_id", pedido.id)
      .in("status", ["pending", "processing"])
      .limit(1);
    if (!erroDaFila && naFila?.length) continue;

    const { error: erroDaEmissao } = erroDaFila
      ? { error: erroDaFila }
      : await admin.rpc("emit_event", {
          p_event_type: EVENTO,
          p_entity_kind: "lgpd_request",
          p_entity_id: pedido.id,
          p_payload: {
            request_id: pedido.id,
            organization_id: pedido.organization_id,
            scope: pedido.scope,
            emergency: pedido.emergency,
            external_customer_id: pedido.external_customer_id,
            contact_id: pedido.contact_id,
          },
          p_metadata: { source: "cron/lgpd-sla-watcher" },
          p_organization_id: pedido.organization_id,
        });
    if (erroDaEmissao) {
      falhas++;
      logger.error("[lgpd-reemitir] pedido parado não foi reemitido", {
        organization_id: pedido.organization_id,
        request_id: pedido.id,
        error: erroDaEmissao.message,
      });
      continue;
    }
    reemitidos++;
  }
  return { reemitidos, falhas };
}
