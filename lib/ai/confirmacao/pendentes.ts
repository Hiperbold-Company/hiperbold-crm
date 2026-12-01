/**
 * O lado do TURNO da confirmação nas ferramentas (Leva 4, migration 1049): ler quais
 * ferramentas a organização marcou e gravar a chamada que espera a equipe.
 *
 * Quem decide QUANDO gravar em vez de executar é a ponte (`lib/ai/runtime/tools.ts`,
 * `wrapMcpTool`), depois de todos os escopos: só vira pendente a escrita que seria permitida.
 *
 * Direção das falhas:
 * - tabela ausente (clone sem a 1049: 42P01 no Postgres, PGRST205 no PostgREST) = nenhuma
 *   ferramenta marcada; o agente segue como antes;
 * - outro erro ao LER as marcadas sobe: quem monta as ferramentas do turno já trata a falha
 *   (o turno segue sem as do catálogo e avisa a Central), o que nunca executa sem a confirmação
 *   que a organização pediu;
 * - o INSERT da pendente que falha (fora o 23505 da pendente igual) não executa a ferramenta:
 *   a resposta ao modelo diz que não foi possível.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { canonicalHash } from "@/lib/agent-engine/agent/tool-breaker";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";

import { podePedirConfirmacao } from "./ferramentas";

export function ehTabelaAusente(erro: { code?: string | null } | null | undefined): boolean {
  return erro?.code === "42P01" || erro?.code === "PGRST205";
}

/** As ferramentas que pedem confirmação nesta organização (só as que PODEM pedir). */
export async function lerFerramentasComConfirmacao(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<Set<string>> {
  const { data, error } = await supabase
    .from("ai_tools_confirmacao")
    .select("tool_name")
    .eq("organization_id", organizationId);
  if (error) {
    if (ehTabelaAusente(error)) return new Set();
    throw new Error(`ai_tools_confirmacao: ${error.message}`);
  }
  return new Set(
    ((data ?? []) as Array<{ tool_name: string }>)
      .map((l) => l.tool_name)
      .filter((nome) => podePedirConfirmacao(nome)),
  );
}

export interface ContextoDaPendente {
  organizationId: string;
  contactId: string | null;
  conversationId: string | null;
  agentId: string | null;
  /** O token efêmero do turno: o ator do audit é o agente. */
  apiTokenId: string | null;
  requestId: string;
}

/** O que volta ao MODELO. Sem `ok: false`: o breaker contaria a espera como falha. */
export type RespostaDaPendente =
  | { ok: true; status: "aguardando_aprovacao"; confirmacao_id: string; mensagem: string }
  | { error: string; mensagem: string };

const MENSAGEM_AGUARDANDO =
  "Esta ação precisa da aprovação de uma pessoa da equipe e NÃO foi executada ainda: ela ficou " +
  "registrada para a equipe aprovar. Não diga ao cliente que já foi feito. Avise que a equipe vai " +
  "confirmar e siga a conversa; não chame esta ferramenta de novo com os mesmos dados.";

/**
 * Grava a chamada como pendente. Idempotente: a mesma ferramenta, com os mesmos argumentos, para
 * o mesmo contato, já pendente, devolve a pendente que existe (o índice único resolve a corrida).
 */
export async function registrarConfirmacaoPendente(
  supabase: SupabaseClient,
  ctx: ContextoDaPendente,
  toolName: string,
  args: Record<string, unknown>,
): Promise<RespostaDaPendente> {
  const argsHash = canonicalHash(args);
  const { data, error } = await supabase
    .from("ai_tool_confirmations")
    .insert({
      organization_id: ctx.organizationId,
      tool_name: toolName,
      args,
      args_hash: argsHash,
      contact_id: ctx.contactId,
      conversation_id: ctx.conversationId,
      proposed_by_agent_id: ctx.agentId,
    })
    .select("id")
    .single();

  if (error && error.code === "23505") {
    let consulta = supabase
      .from("ai_tool_confirmations")
      .select("id")
      .eq("organization_id", ctx.organizationId)
      .eq("tool_name", toolName)
      .eq("args_hash", argsHash)
      .eq("status", "pending");
    consulta = ctx.contactId ? consulta.eq("contact_id", ctx.contactId) : consulta.is("contact_id", null);
    const { data: existente } = await consulta.limit(1).maybeSingle();
    return {
      ok: true,
      status: "aguardando_aprovacao",
      confirmacao_id: (existente as { id: string } | null)?.id ?? "",
      mensagem: MENSAGEM_AGUARDANDO,
    };
  }
  if (error || !data) {
    logger.warn("confirmação de ferramenta não gravada; a ferramenta não foi executada", {
      organization_id: ctx.organizationId,
      tool_name: toolName,
      code: error?.code ?? null,
    });
    return {
      error: "confirmacao_nao_registrada",
      mensagem:
        "Esta ação precisa da aprovação da equipe e não foi possível registrá-la agora. Ela NÃO foi " +
        "executada: não diga ao cliente que foi feita; diga que a equipe vai verificar.",
    };
  }

  const id = (data as { id: string }).id;
  void audit({
    action: "ai_tool_confirmation.created",
    actorUserId: null,
    actorApiTokenId: ctx.apiTokenId,
    organizationId: ctx.organizationId,
    resourceType: "ai_tool_confirmation",
    resourceId: id,
    requestId: ctx.requestId,
    // Só o nome e os ids: os argumentos podem citar a pessoa e moram só na tabela.
    metadata: { tool_name: toolName, agent_id: ctx.agentId, conversation_id: ctx.conversationId },
  });
  return { ok: true, status: "aguardando_aprovacao", confirmacao_id: id, mensagem: MENSAGEM_AGUARDANDO };
}
