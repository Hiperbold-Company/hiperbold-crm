/**
 * AVISO NA CENTRAL QUANDO A IA PROPÕE TROCAR O E-MAIL DA FICHA.
 *
 * A troca de e-mail que a IA ouviu (`crm_update_contact`, ficha que JÁ tem e-mail) nunca grava direto:
 * vira proposta na ficha do contato ("O assistente ouviu isto na conversa"). Só que a proposta só era
 * vista por quem abrisse aquela ficha — e uma troca de e-mail sem ninguém olhando vence em silêncio.
 * Este item leva a equipe até a ficha.
 *
 * Regras:
 *  - Só a TROCA abre item. E-mail em ficha vazia grava direto (nada a conferir), e o 409 de e-mail de
 *    outra ficha não abre: quem chama decide (ver `lib/mcp/tools/editar-contato.ts`).
 *  - Título e corpo FIXOS, sem o e-mail: o aviso é lido por quem talvez não devesse ver o dado, e o
 *    detalhe continua na ficha, onde a permissão da ficha vale. Nenhum audit novo: a proposta já
 *    registra o seu `contact.field_proposed`.
 *  - Idempotente no banco: índice único parcial `agent_inbox_troca_de_email_aberto_unico` (migration
 *    1077), um item não resolvido por contato. Como só existe UMA proposta de e-mail pendente por
 *    contato (`uq_contact_field_proposals_uma_viva`), é um item por proposta enquanto ela espera.
 *    O 23505 é "já existe".
 *  - NUNCA lança: o aviso não muda o desfecho da ferramenta; falha vai ao log.
 *  - FECHA quando a proposta de e-mail sai de `pending` (`resolverAvisoDeTrocaDeEmail`): confirmada
 *    ou recusada (`app/api/v1/contacts/[id]/proposals/[proposal_id]/route.ts`) ou vencida
 *    (`vencePropostasDeDado`). Sem isso o item ficava aberto para sempre e, pelo índice único, a
 *    próxima troca do mesmo contato não abria aviso nenhum (o 23505 era lido como "já existe").
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { traduzir } from "@/lib/i18n/dicionario";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";

export const KIND_TROCA_DE_EMAIL_PROPOSTA = "troca_de_email_proposta" as const;

export const TITULO_DO_AVISO_DE_TROCA_DE_EMAIL = "Troca de e-mail proposta pela IA";
export const CORPO_DO_AVISO_DE_TROCA_DE_EMAIL =
  "A IA ouviu do cliente um e-mail diferente do que está na ficha. Nada foi trocado: abra o contato, confira o que ele escreveu e decida.";

export async function abrirAvisoDeTrocaDeEmail(
  db: SupabaseClient,
  alvo: { organizationId: string; contactId: string },
): Promise<void> {
  try {
    const { data: organizacao } = await db
      .from("organizations")
      .select("locale")
      .eq("id", alvo.organizationId)
      .maybeSingle();
    const idioma = normalizarIdioma((organizacao as { locale: string | null } | null)?.locale);
    const { error } = await db.from("agent_inbox_items").insert({
      organization_id: alvo.organizationId,
      kind: KIND_TROCA_DE_EMAIL_PROPOSTA,
      severity: "info",
      title: traduzir(TITULO_DO_AVISO_DE_TROCA_DE_EMAIL, idioma),
      body: traduzir(CORPO_DO_AVISO_DE_TROCA_DE_EMAIL, idioma),
      ref_kind: "contact",
      ref_id: alvo.contactId,
      status: "open",
    });
    if (error && (error as { code?: string }).code !== "23505") throw new Error(error.message);
  } catch (err) {
    logger.error("[contato.troca-de-email] item na Central não foi aberto", {
      organization_id: alvo.organizationId,
      contact_id: alvo.contactId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Resolve o item `troca_de_email_proposta` não resolvido do contato (`open` ou `ack`: o índice cobre
 * os dois). Quem decidiu fica no audit da decisão; aqui, `status` + `resolved_at`, como os demais
 * avisos de servidor. `organization_id` explícito: quem chama passa o cliente de serviço. Nunca lança.
 */
export async function resolverAvisoDeTrocaDeEmail(
  db: SupabaseClient,
  alvo: { organizationId: string; contactId: string },
): Promise<void> {
  try {
    const { error } = await db
      .from("agent_inbox_items")
      .update({ status: "resolved", resolved_at: new Date().toISOString() })
      .eq("organization_id", alvo.organizationId)
      .eq("kind", KIND_TROCA_DE_EMAIL_PROPOSTA)
      .eq("ref_kind", "contact")
      .eq("ref_id", alvo.contactId)
      .neq("status", "resolved");
    if (error) throw new Error(error.message);
  } catch (err) {
    logger.error("[contato.troca-de-email] item na Central não foi resolvido", {
      organization_id: alvo.organizationId,
      contact_id: alvo.contactId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
