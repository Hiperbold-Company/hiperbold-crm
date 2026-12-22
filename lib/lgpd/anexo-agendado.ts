/**
 * O ANEXO DA MENSAGEM AGENDADA NA ANONIMIZAÇÃO (migration 1302).
 *
 * A cascata do banco (passo 6z) redige o texto da agendada, mas não conhece o
 * anexo. Aqui o arquivo vai para a fila de remoção e só então a linha perde os
 * ponteiros, com a mesma redação do 6z no mesmo UPDATE (o CHECK não aceita texto
 * vazio sem anexo). Falha FECHADA: sem linha na fila, o ponteiro fica, porque
 * zerá-lo deixaria o arquivo no bucket sem ninguém capaz de achá-lo.
 *
 * A rede é o passo 0b de `fn_enfileirar_midia_vencida`, no cron diário.
 *
 * Exige o cliente de SERVIÇO: `authenticated` só tem SELECT em
 * `scheduled_messages`. Por isso toda consulta filtra a organização à mão.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { BUCKET_DO_ANEXO } from "@/lib/mensagens-agendadas/anexo";
import { isMediaPathOfOrg } from "@/lib/messaging/media/upload-validation";

import { MENSAGEM_REDIGIDA } from "./cascata";

/** O mesmo motivo que o passo 6z da cascata grava. */
const MOTIVO_CANCELADA_POR_LGPD = "Cancelada: o contato foi anonimizado (LGPD).";

interface AgendadaComAnexo {
  id: string;
  status: string;
  media_storage_path: string | null;
}

/** Devolve quantas agendadas perderam o anexo. `requestId` = o pedido LGPD, quando há um. */
export async function apagarAnexosAgendados(
  admin: SupabaseClient,
  alvo: { organizationId: string; contactId: string; requestId: string | null },
): Promise<number> {
  const conversas = await admin
    .from("conversations")
    .select("id")
    .eq("organization_id", alvo.organizationId)
    .eq("contact_id", alvo.contactId);
  if (conversas.error) throw new Error(`[lgpd-anexo-agendado] conversas: ${conversas.error.message}`);
  const idsDasConversas = ((conversas.data ?? []) as { id: string }[]).map((c) => c.id);

  // Pelo contato OU pela conversa dele, como o 6z: `contact_id` é `on delete set null`.
  const comAnexo = () =>
    admin
      .from("scheduled_messages")
      .select("id, status, media_storage_path")
      .eq("organization_id", alvo.organizationId)
      .not("media_storage_path", "is", null);
  const leituras = [await comAnexo().eq("contact_id", alvo.contactId)];
  if (idsDasConversas.length > 0) leituras.push(await comAnexo().in("conversation_id", idsDasConversas));

  const linhas = new Map<string, AgendadaComAnexo>();
  for (const { data, error } of leituras) {
    if (error) throw new Error(`[lgpd-anexo-agendado] agendadas: ${error.message}`);
    for (const linha of (data ?? []) as AgendadaComAnexo[]) linhas.set(linha.id, linha);
  }

  for (const linha of linhas.values()) {
    const caminho = linha.media_storage_path;
    // A fila remove com a chave de serviço: só o que é da pasta desta organização.
    if (caminho && isMediaPathOfOrg(caminho, alvo.organizationId)) {
      const { error } = await admin.from("storage_redaction_queue").upsert(
        {
          organization_id: alvo.organizationId,
          request_id: alvo.requestId,
          bucket: BUCKET_DO_ANEXO,
          object_path: caminho,
          status: "pending",
          attempts: 0,
          processed_at: null,
          error_message: null,
        },
        { onConflict: "bucket,object_path" },
      );
      if (error) throw new Error(`[lgpd-anexo-agendado] arquivo não enfileirado: ${error.message}`);
    }
    const agora = new Date().toISOString();
    const { error } = await admin
      .from("scheduled_messages")
      .update({
        media_storage_path: null,
        media_filename: null,
        media_mime: null,
        media_size_bytes: null,
        body: MENSAGEM_REDIGIDA,
        template: null,
        updated_at: agora,
        ...(linha.status === "agendada"
          ? { status: "cancelada", motivo: MOTIVO_CANCELADA_POR_LGPD, concluida_em: agora }
          : {}),
      })
      .eq("organization_id", alvo.organizationId)
      .eq("id", linha.id);
    if (error) throw new Error(`[lgpd-anexo-agendado] agendada ${linha.id}: ${error.message}`);
  }
  return linhas.size;
}
