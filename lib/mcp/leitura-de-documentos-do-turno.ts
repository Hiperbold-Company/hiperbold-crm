import {
  agenteLeDocumentos,
  leitorSemAgenteLeDocumentos,
  politicaDeDocumentosPeloServico,
} from "@/lib/agent-engine/edge/crm/leitura-de-documentos";
import { semNomeDeArquivo } from "@/lib/agent-engine/edge/crm/moldura-de-midia";

import type { McpContext } from "./types";

/**
 * A ferramenta chamada no TURNO de um agente pode devolver o que veio num
 * documento do cliente? Vale a opção do agente do turno; sem ele, a da conversa.
 * Fora de um turno (API, integração, tela) nada muda: a equipe segue vendo tudo.
 */
export async function turnoLeDocumentos(ctx: McpContext, conversationId?: string): Promise<boolean> {
  if (!ctx.contatoDoTurno) return true;
  const agentId = ctx.actor.type === "ai_agent" ? ctx.actor.agent_id : undefined;
  if (agentId) return agenteLeDocumentos(ctx.supabase, ctx.organizationId, agentId);
  if (!conversationId) return false;
  return leitorSemAgenteLeDocumentos(
    () => politicaDeDocumentosPeloServico(ctx.supabase, ctx.organizationId, conversationId),
    ctx.organizationId,
  );
}

/** A prévia da última mensagem: alguns canais gravam nela o nome do arquivo. Só consulta quando é o caso. */
export async function previaNoTurno(
  ctx: McpContext,
  previa: string | null,
  conversationId: string,
): Promise<string | null> {
  const semNome = semNomeDeArquivo(previa);
  return semNome === previa || (await turnoLeDocumentos(ctx, conversationId)) ? previa : semNome;
}
