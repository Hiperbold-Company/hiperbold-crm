import { preencherCarteiraVaziaPorIntegracao } from "@/lib/carteira/preenche-ao-assumir";
import type { McpContext } from "./types";

/**
 * Uma tool acabou de deixar a conversa com `destinatarioId`: se quem chamou foi uma
 * INTEGRAÇÃO, o cliente sem carteira passa a ser dessa pessoa (opção da empresa,
 * desligada de fábrica). Nunca lança.
 *
 * O que separa a integração do agente de IA do CRM é `tokenScopes`, que só a porta
 * MCP externa preenche. O tipo do ator não serve: uma chave de API com o escopo
 * `actor:ai_agent` também chega como `ai_agent`.
 */
export async function preencherCarteiraDoDestinatario(
  ctx: McpContext,
  contactId: string | null | undefined,
  destinatarioId: string | null,
): Promise<void> {
  if (ctx.tokenScopes === undefined || destinatarioId === null) return;
  await preencherCarteiraVaziaPorIntegracao({
    organizationId: ctx.organizationId,
    contactId,
    destinatarioId,
    requestId: ctx.requestId,
    ator: ctx.actor,
    apiTokenId: ctx.apiTokenId,
  });
}
