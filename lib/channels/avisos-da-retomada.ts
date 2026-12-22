/**
 * O aviso da Central para o pedido de sair que nem as tentativas da retomada gravaram. Os outros
 * avisos dela são reaproveitados: `avisarClienteSemResposta` e `avisarMensagemPerdida`.
 *
 * `kind: "other"` porque os `kind` têm CHECK no banco e este não pede tela nem regra nova.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";

export const TITULO_DO_PEDIDO_DE_SAIDA_PENDENTE = "Um cliente pediu para sair e o pedido não foi registrado";

/**
 * O contato segue recebendo até alguém agir. Um aviso aberto por conversa, no idioma da empresa,
 * sem nome, telefone nem texto do cliente. Nunca lança.
 */
export async function avisarPedidoDeSaidaPendente(
  admin: SupabaseClient,
  alvo: { organizationId: string; conversationId: string },
): Promise<void> {
  try {
    const idioma = await idiomaDoAviso(admin, alvo.organizationId);
    const title = traduzir(TITULO_DO_PEDIDO_DE_SAIDA_PENDENTE, idioma);
    const { data: jaAberto } = await admin
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", alvo.organizationId)
      .eq("kind", "other")
      .eq("status", "open")
      .eq("title", title)
      .eq("ref_id", alvo.conversationId)
      .limit(1)
      .maybeSingle();
    if (jaAberto) return;
    const { error } = await admin.from("agent_inbox_items").insert({
      organization_id: alvo.organizationId,
      kind: "other",
      severity: "critical",
      title,
      body: traduzir(
        "O cliente pediu para não receber mais mensagens, mas o sistema não conseguiu bloquear o contato. Enquanto isso, campanhas e respostas automáticas ainda podem escrever para ele. Abra a conversa, bloqueie o contato e marque este aviso como resolvido.",
        idioma,
      ),
      status: "open",
      ref_kind: "conversation",
      ref_id: alvo.conversationId,
    });
    if (error) throw new Error(error.message);
  } catch (err) {
    logger.error("[efeitos] aviso do pedido de saída falhou", {
      organization_id: alvo.organizationId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }
}
