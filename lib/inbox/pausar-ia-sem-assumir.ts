/**
 * QUEM NÃO RECEBE ATENDIMENTO RESPONDEU (migration 1322): a IA para, a conversa segue sem dono.
 *
 * Para os outros, responder assume a conversa, e é o assumir que cala a IA sem prazo. Esta pessoa não assume, e
 * só com a janela de 5 minutos a IA voltaria a falar por cima do atendimento dela. O valor gravado é o mesmo de
 * "Pausar o automático": a conversa vai para a fila de quem espera atendente e mostra "Devolver ao automático".
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import { registrarTrocaDeComando } from "@/lib/inbox/atividade-de-comando";

const MOTIVO = "Respondeu sem assumir e pausou o atendimento automático";

export async function pausarIaSemAssumir(p: {
  supabase: SupabaseClient;
  organizationId: string;
  conversationId: string;
  actor: Actor;
  requestId: string;
}): Promise<void> {
  // As condições vão na ESCRITA: alguém pode ter assumido no meio, e a segunda resposta não registra outra pausa.
  const { data, error } = await p.supabase
    .from("conversations")
    .update({
      bot_silenced_until: "infinity",
      last_handoff_reason: "Automático pausado pelo atendente",
      bot_paused_at: new Date().toISOString(),
    })
    .eq("id", p.conversationId)
    .eq("organization_id", p.organizationId)
    .is("assigned_to_user_id", null)
    .or("bot_silenced_until.is.null,bot_silenced_until.lt.infinity")
    .select("id, contact_id")
    .maybeSingle();
  if (error) throw error;
  if (!data) return;

  await audit({
    action: "conversation.ai_paused",
    actorUserId: p.actor.id,
    organizationId: p.organizationId,
    resourceType: "conversation",
    resourceId: p.conversationId,
    requestId: p.requestId,
    metadata: { assumiu_ao_pausar: false, ao_responder: true },
  });
  await registrarTrocaDeComando({
    supabase: p.supabase,
    organizationId: p.organizationId,
    conversationId: p.conversationId,
    contactId: (data as { contact_id: string | null }).contact_id,
    tipo: "conversation_ai_paused",
    actor: p.actor,
    motivo: MOTIVO,
    payload: { assumiu_ao_pausar: false },
  });
}
