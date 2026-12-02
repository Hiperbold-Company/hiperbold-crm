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

import { PRAZO_DA_PENDENTE_MS, TETO_DE_PENDENTES_POR_CONTATO, podePedirConfirmacao } from "./ferramentas";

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
  | { ok: true; status: "pedidos_aguardando"; mensagem: string }
  | { error: string; mensagem: string };

const MENSAGEM_NO_TETO =
  "Já há pedidos desta ação para este contato aguardando a aprovação da equipe. Esta chamada NÃO " +
  "foi registrada nem executada: não peça de novo. Avise o cliente que a equipe vai confirmar e siga a conversa.";

const MENSAGEM_AGUARDANDO =
  "Esta ação precisa da aprovação de uma pessoa da equipe e NÃO foi executada ainda: ela ficou " +
  "registrada para a equipe aprovar. Não diga ao cliente que já foi feito. Avise que a equipe vai " +
  "confirmar e siga a conversa; não chame esta ferramenta de novo com os mesmos dados.";

/**
 * Grava a chamada como pendente. Antes, marca as vencidas (7 dias) do mesmo contato e ferramenta
 * e respeita o teto de pendentes (`TETO_DE_PENDENTES_POR_CONTATO`). Idempotente: a mesma ferramenta, com os mesmos argumentos, para
 * o mesmo contato, já pendente, devolve a pendente que existe (o índice único resolve a corrida).
 */
export async function registrarConfirmacaoPendente(
  supabase: SupabaseClient,
  ctx: ContextoDaPendente,
  toolName: string,
  args: Record<string, unknown>,
): Promise<RespostaDaPendente> {
  const argsHash = canonicalHash(args);
  // O contato do turno (ou "sem contato") como filtro: `.or` aceita os dois casos sem tipo genérico.
  const filtroDoContato = ctx.contactId ? `contact_id.eq.${ctx.contactId}` : "contact_id.is.null";

  // As vencidas deste contato e desta ferramenta saem da fila (não contam no teto e liberam a
  // pendente igual): viram `failed` com o código `vencida`, sem executar nada.
  const limite = new Date(Date.now() - PRAZO_DA_PENDENTE_MS).toISOString();
  const { error: vencerErr } = await supabase
    .from("ai_tool_confirmations")
    .update({ status: "failed", decided_at: new Date().toISOString(), resultado_codigo: "vencida" })
    .eq("organization_id", ctx.organizationId)
    .eq("tool_name", toolName)
    .eq("status", "pending")
    .lt("proposed_at", limite)
    .or(filtroDoContato);
  if (vencerErr) logger.warn("pendentes vencidas não marcadas", { organization_id: ctx.organizationId, code: vencerErr.code ?? null });

  // Teto: acima de N pendentes do mesmo contato e da mesma ferramenta, nada é gravado.
  const { count, error: contarErr } = await supabase
    .from("ai_tool_confirmations")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", ctx.organizationId)
    .eq("tool_name", toolName)
    .eq("status", "pending")
    .or(filtroDoContato);
  if (!contarErr && (count ?? 0) >= TETO_DE_PENDENTES_POR_CONTATO) {
    return { ok: true, status: "pedidos_aguardando", mensagem: MENSAGEM_NO_TETO };
  }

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
    const { data: existente } = await supabase
      .from("ai_tool_confirmations")
      .select("id")
      .eq("organization_id", ctx.organizationId)
      .eq("tool_name", toolName)
      .eq("args_hash", argsHash)
      .eq("status", "pending")
      .or(filtroDoContato)
      .limit(1)
      .maybeSingle();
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
