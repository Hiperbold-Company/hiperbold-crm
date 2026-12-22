/**
 * O pedido de exclusão que o webhook gravou e cujo evento não saiu.
 *
 * O webhook da Nuvemshop grava o pedido e depois emite `lgpd.redact_received`. Se a emissão
 * falha, a loja já recebeu 200 e não reentrega: o pedido fica em `received` sem ninguém para
 * processá-lo. Esta varredura emite de novo, com o mesmo conteúdo.
 *
 * Só exclusão vinda da loja. O pedido de DADOS em `received` espera a aprovação de uma
 * pessoa, e emitir por ela mandaria o arquivo ao titular sem conferência. O pedido da loja
 * que trocou de empresa também espera uma pessoa, e a troca é conferida de novo aqui: entre
 * a chegada do pedido e a reemissão a loja pode ter mudado de dono.
 *
 * Não duplica: pula o pedido que já tem evento na fila e, antes de emitir, reivindica o
 * pedido com um UPDATE que só casa se ninguém mexeu nele nos últimos 30 minutos. O gatilho da
 * tabela avança `updated_at`, então de duas rodadas que se cruzam só uma emite. Se a emissão
 * falhar depois disso, o pedido volta a ser candidato na rodada seguinte.
 */
import { logger } from "@/lib/logger";
import type { createAdminClient } from "@/lib/supabase/admin";
import { LOJA_TROCOU_DE_EMPRESA, lojaTrocouDeEmpresa, type LgpdRequest } from "@/lib/lgpd/types";
import { lojaTrocouDeEmpresaRecentemente } from "@/lib/nuvemshop/loja-em-varias-empresas";

const PARADO_HA_MS = 30 * 60 * 1000;
const TETO_POR_RODADA = 200;
const EVENTO = "lgpd.redact_received";

type Pedido = Pick<
  LgpdRequest,
  | "id"
  | "organization_id"
  | "request_type"
  | "scope"
  | "emergency"
  | "contact_id"
  | "external_customer_id"
  | "request_payload"
  | "error_message"
>;

type Admin = ReturnType<typeof createAdminClient>;

/**
 * A loja do pedido ainda é da empresa dele? A mesma regra do webhook `store/redact`: a empresa
 * sai de `tenant_integrations` pelo número da loja, e troca recente também barra. Lança quando
 * não dá para confirmar (leitura falhou, loja em nenhuma empresa ou em mais de uma).
 */
async function lojaMudouDeEmpresa(admin: Admin, pedido: Pedido, agora: Date): Promise<boolean> {
  const storeId = (pedido.request_payload as { store_id?: unknown } | null)?.store_id;
  if (typeof storeId !== "string" || !storeId) throw new Error("pedido_sem_loja");
  // Sem filtro de organização de propósito: a pergunta é qual delas tem a loja.
  const { data, error } = await admin
    .from("tenant_integrations")
    .select("organization_id")
    .eq("provider", "nuvemshop")
    .eq("store_metadata->>store_id", storeId)
    .maybeSingle();
  if (error) throw new Error(`store_lookup_failed: ${error.message}`);
  if (!data) throw new Error("loja_sem_empresa");
  if (data.organization_id !== pedido.organization_id) return true;
  return lojaTrocouDeEmpresaRecentemente(admin, storeId, agora);
}

export async function reemitirPedidosParados(
  admin: Admin,
  agora: Date,
): Promise<{ reemitidos: number; em_revisao: number; falhas: number }> {
  const corte = new Date(agora.getTime() - PARADO_HA_MS).toISOString();
  // Varredura da plataforma: a organização de cada linha vem do próprio pedido.
  const { data, error } = await admin
    .from("lgpd_requests")
    .select("id, organization_id, request_type, scope, emergency, contact_id, external_customer_id, request_payload, error_message")
    .eq("status", "received")
    .eq("source", "nuvemshop")
    .in("request_type", ["redact", "store_redact"])
    .lt("received_at", corte)
    .order("received_at", { ascending: true })
    .limit(TETO_POR_RODADA);
  if (error) {
    logger.error("[lgpd-reemitir] leitura dos pedidos parados falhou", { error: error.message });
    return { reemitidos: 0, em_revisao: 0, falhas: 1 };
  }

  let reemitidos = 0;
  let em_revisao = 0;
  let falhas = 0;
  const falhou = (pedido: Pedido, erro: string) => {
    falhas++;
    logger.error("[lgpd-reemitir] pedido parado não foi reemitido", {
      organization_id: pedido.organization_id,
      request_id: pedido.id,
      error: erro,
    });
  };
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
    if (erroDaFila) {
      falhou(pedido, erroDaFila.message);
      continue;
    }
    if (naFila?.length) continue;

    let mudou = false;
    if (pedido.request_type === "store_redact") {
      try {
        mudou = await lojaMudouDeEmpresa(admin, pedido, agora);
      } catch (err) {
        // Sem a resposta não se apaga nada: o pedido fica em `received`, e o alarme de prazo o mostra.
        falhou(pedido, err instanceof Error ? err.message : String(err));
        continue;
      }
    }

    // A reivindicação e, se a loja mudou, a passagem para a revisão com a marca que impede a aprovação.
    const { data: assumido, error: erroAoAssumir } = await admin
      .from("lgpd_requests")
      .update(
        mudou
          ? {
              status: "pending_review",
              error_message: LOJA_TROCOU_DE_EMPRESA,
              request_payload: { ...pedido.request_payload, motivo_da_revisao: LOJA_TROCOU_DE_EMPRESA },
            }
          : { updated_at: new Date().toISOString() },
      )
      .eq("organization_id", pedido.organization_id)
      .eq("id", pedido.id)
      .eq("status", "received")
      .lte("updated_at", corte)
      .select("id");
    if (erroAoAssumir) {
      falhou(pedido, erroAoAssumir.message);
      continue;
    }
    if (!assumido?.length) continue;
    if (mudou) {
      em_revisao++;
      continue;
    }

    const { error: erroDaEmissao } = await admin.rpc("emit_event", {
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
      falhou(pedido, erroDaEmissao.message);
      continue;
    }
    reemitidos++;
  }
  return { reemitidos, em_revisao, falhas };
}
