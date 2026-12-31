import { preencherCarteiraVaziaPorIntegracao } from "@/lib/carteira/preenche-ao-assumir";
import { roleAtLeast } from "@/lib/auth/types";
import type { McpContext } from "./types";

/**
 * Uma tool acabou de deixar a conversa com `destinatarioId`: se quem chamou foi uma
 * INTEGRAÇÃO, o cliente sem carteira passa a ser dessa pessoa (opção da empresa,
 * desligada de fábrica). Nunca lança.
 *
 * O que separa a integração do agente de IA do CRM é `tokenScopes`, que só a porta
 * MCP externa preenche. O tipo do ator não serve: uma chave de API com o escopo
 * `actor:ai_agent` também chega como `ai_agent`.
 *
 * E a chave precisa ter papel de GERENTE: a carteira leva junto negócios e conversas, e
 * passar negócio para outra pessoa é de gerente (D-148, `lib/leads/owner-patch.ts`).
 * Chave de papel menor continua atribuindo a conversa; a carteira é que não muda.
 */
export async function preencherCarteiraDoDestinatario(
  ctx: McpContext,
  conversa: { id: string; contact_id: string | null | undefined },
  destinatarioId: string | null,
): Promise<void> {
  if (ctx.tokenScopes === undefined || destinatarioId === null) return;
  if (!roleAtLeast(ctx.role, "manager")) return;
  await preencherCarteiraVaziaPorIntegracao({
    organizationId: ctx.organizationId,
    conversationId: conversa.id,
    contactId: conversa.contact_id,
    destinatarioId,
    requestId: ctx.requestId,
    ator: ctx.actor,
    apiTokenId: ctx.apiTokenId,
  });
}
