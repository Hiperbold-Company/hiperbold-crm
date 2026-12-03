/**
 * FECHAR UMA CONVERSA — a transição única, para a tela e para o agente de IA.
 *
 * O botão Encerrar (`POST /api/v1/conversations/[id]/close`) e a ferramenta
 * `crm_close_conversation` (`lib/mcp/tools/fechar-conversa.ts`) passam por aqui:
 * a mesma chamada a `fn_service_status` com `closed` e a revisão esperada (o CAS
 * da migration 0514, PT409), a mesma tradução de conflito e o mesmo audit
 * `conversation.closed`. O que é de cada um fica de fora: a conferência de
 * controle e a devolução ao automático são da tela; a recusa de conversa com
 * pessoa responsável e de caso aberto é da ferramenta.
 *
 * Quem chama passa o cliente de serviço: `fn_service_status` só tem EXECUTE para
 * `service_role`. `organizationId` vem de fonte confiável (sessão ou contexto do
 * turno), nunca do corpo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import type { Conversation } from "@/lib/types/messaging";

export type DesfechoDoFechamento =
  | { ok: true; conversa: Conversation }
  | { ok: false; motivo: "conflito" }
  | { ok: false; motivo: "erro"; mensagem: string };

export interface AutoriaDoFechamento {
  actorUserId: string | null;
  actorApiTokenId?: string | null;
  /** Vai para `api_audit_log.metadata` (quem fechou quando não é pessoa, e o motivo). */
  metadata?: Record<string, unknown>;
}

export async function fecharAtendimentoDaConversa(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    conversationId: string;
    expectedRevision: number;
    requestId: string;
    autoria: AutoriaDoFechamento;
  },
): Promise<DesfechoDoFechamento> {
  const { data, error } = await admin.rpc("fn_service_status", {
    p_org: entrada.organizationId,
    p_conversation: entrada.conversationId,
    p_status: "closed",
    p_expected: entrada.expectedRevision,
  });
  // PT409: revisão obsoleta (migration 0514). 40001: contato trocou no meio, ou banco anterior à 0514.
  if (error) {
    if (error.code === "PT409" || error.code === "40001") return { ok: false, motivo: "conflito" };
    return { ok: false, motivo: "erro", mensagem: error.message };
  }
  const conversa = data as unknown as Conversation;

  await audit({
    action: "conversation.closed",
    actorUserId: entrada.autoria.actorUserId,
    ...(entrada.autoria.actorApiTokenId ? { actorApiTokenId: entrada.autoria.actorApiTokenId } : {}),
    organizationId: conversa.organization_id,
    resourceType: "conversation",
    resourceId: conversa.id,
    requestId: entrada.requestId,
    ...(entrada.autoria.metadata ? { metadata: entrada.autoria.metadata } : {}),
  });

  return { ok: true, conversa };
}
