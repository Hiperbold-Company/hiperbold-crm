/**
 * EXECUTAR A FERRAMENTA APROVADA (Leva 4, migration 1049).
 *
 * A equipe aprovou em IA › Sugestões uma chamada que o agente quis fazer. Aqui ela roda pela
 * MESMA ponte do turno (`pickToolsFromMcp` → `wrapMcpTool`): higiene de argumentos, papel e
 * escopo do token, escopo do contato do turno, negócio da conversa, escopo de funil, auditoria
 * da chamada em `api_audit_log` e a recusa do próprio handler. Nada da lógica da ferramenta é
 * reescrito — e, como a ponte é a mesma, o ESTADO ATUAL é revalidado: o negócio que mudou de
 * funil, o contato que não é mais da conversa, a capacidade que a organização desligou recusam
 * do mesmo jeito que recusariam no turno.
 *
 * O ator da ferramenta é o AGENTE que a pediu (token efêmero, como no turno); quem aprovou fica
 * no audit da decisão (`ai_tool_confirmation.approved`). Sem `confirmacao` na montagem: a chamada
 * aprovada não vira pendente de novo.
 *
 * Pré-condições conferidas antes de montar:
 * - a ferramenta ainda pode pedir confirmação (`podePedirConfirmacao`);
 * - o agente ainda existe, não está arquivado e tem versão publicada;
 * - a versão publicada ainda tem a ferramenta (`tool_ids` do Conversador ou `operator_tool_ids`);
 * - a organização não desligou a ferramenta (`ai_tools_desligadas`, migration 1050): desligada,
 *   a pendente aprovada vira `failed` com o código `ferramenta_desligada`.
 *
 * Nunca lança: o desfecho volta em código curto, que é o que se grava em `resultado_codigo`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Tool } from "ai";

import { pickToolsFromMcp, type PickToolsInput } from "@/lib/ai/runtime/tools";
import { mintEphemeralToken, revokeEphemeralToken } from "@/lib/ai/runtime/mcp_token";
import type { McpAuthResult } from "@/lib/mcp/auth";
import type { McpContext } from "@/lib/mcp/types";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { logger } from "@/lib/logger";
import { lerFerramentasDesligadas } from "@/lib/ai/ferramentas/desligadas";

import { podePedirConfirmacao } from "./ferramentas";

export interface ConfirmacaoParaExecutar {
  id: string;
  organization_id: string;
  tool_name: string;
  args: Record<string, unknown>;
  /** A revisão que a equipe aprovou: os argumentos finais da ponte precisam ter este hash. */
  args_hash: string;
  contact_id: string | null;
  /** A conversa do turno que pediu (`ai_tool_confirmations.conversation_id`); ausente = nenhuma. */
  conversation_id?: string | null;
  proposed_by_agent_id: string | null;
}

export type DesfechoDaExecucao = { ok: true } | { ok: false; codigo: string };

export interface DependenciasDaExecucao {
  montar: (entrada: PickToolsInput) => Record<string, Tool>;
  /** As ferramentas que a organização desligou (migration 1050). Ausente = a leitura real. */
  desligadas?: typeof lerFerramentasDesligadas;
  mint: typeof mintEphemeralToken;
  revogar: typeof revokeEphemeralToken;
  modulos: typeof modulosLigados;
  capacidades: typeof capacidadesDaOrganizacao;
}

const PADRAO: DependenciasDaExecucao = {
  montar: pickToolsFromMcp,
  mint: mintEphemeralToken,
  revogar: revokeEphemeralToken,
  modulos: modulosLigados,
  capacidades: capacidadesDaOrganizacao,
};

/** O resultado da ponte é recusa ou erro? (as convenções que `wrapMcpTool` devolve) */
export function codigoDaRecusa(resultado: unknown): string | null {
  if (typeof resultado !== "object" || resultado === null) return null;
  const r = resultado as Record<string, unknown>;
  if (r.permitido === false) {
    // Código próprio: a tela explica que os dados mudaram desde o pedido.
    if (r.motivo === "argumentos_mudaram") return "argumentos_mudaram";
    return typeof r.motivo === "string" ? `recusada:${r.motivo}` : "recusada";
  }
  if (r.ok === false) {
    const erro = r.error as { code?: unknown } | undefined;
    return typeof erro?.code === "string" ? `falhou:${erro.code}` : "falhou";
  }
  if (r.resultado_incerto === true) return "resultado_incerto";
  if ("error" in r && r.error !== undefined && r.error !== null) return "erro_da_ferramenta";
  return null;
}

export async function executarFerramentaAprovada(
  admin: SupabaseClient,
  c: ConfirmacaoParaExecutar,
  deps: DependenciasDaExecucao = PADRAO,
): Promise<DesfechoDaExecucao> {
  if (!podePedirConfirmacao(c.tool_name)) return { ok: false, codigo: "ferramenta_nao_confirmavel" };
  if (!c.proposed_by_agent_id) return { ok: false, codigo: "agente_ausente" };

  const { data: agente, error: agenteErr } = await admin
    .from("ai_agents")
    .select("id, created_by, published_version_id, archived_at")
    .eq("organization_id", c.organization_id)
    .eq("id", c.proposed_by_agent_id)
    .maybeSingle();
  if (agenteErr) return { ok: false, codigo: "leitura_falhou" };
  const a = agente as {
    id: string;
    created_by: string | null;
    published_version_id: string | null;
    archived_at: string | null;
  } | null;
  if (!a || a.archived_at || !a.published_version_id) return { ok: false, codigo: "agente_sem_versao_publicada" };

  const { data: versao, error: versaoErr } = await admin
    .from("ai_agent_versions")
    .select("id, status, tool_ids, operator_tool_ids, pipeline_ids, proposal_ai_draft_enabled, created_by")
    .eq("organization_id", c.organization_id)
    .eq("id", a.published_version_id)
    .maybeSingle();
  if (versaoErr) return { ok: false, codigo: "leitura_falhou" };
  const v = versao as {
    status: string;
    tool_ids: string[] | null;
    operator_tool_ids: string[] | null;
    pipeline_ids: string[] | null;
    proposal_ai_draft_enabled: boolean | null;
    created_by: string | null;
  } | null;
  if (!v || v.status !== "published") return { ok: false, codigo: "agente_sem_versao_publicada" };

  const doConversador = (v.tool_ids ?? []).includes(c.tool_name);
  const doOperador = (v.operator_tool_ids ?? []).includes(c.tool_name);
  if (!doConversador && !doOperador) return { ok: false, codigo: "ferramenta_fora_do_agente" };

  // A organização DESLIGOU a ferramenta depois do pedido (migration 1050): a pendente antiga não
  // a ressuscita. Erro de leitura não executa (a direção segura é não agir).
  let desligadas: Set<string>;
  try {
    desligadas = await (deps.desligadas ?? lerFerramentasDesligadas)(admin, c.organization_id);
  } catch {
    return { ok: false, codigo: "leitura_falhou" };
  }
  if (desligadas.has(c.tool_name)) return { ok: false, codigo: "ferramenta_desligada" };

  let tokenId: string | null = null;
  try {
    const token = await deps.mint({
      organizationId: c.organization_id,
      runId: c.id,
      readOnly: false,
      versionCreatedBy: v.created_by ?? undefined,
      agentCreatedBy: a.created_by ?? undefined,
    });
    tokenId = token.id;

    const ctx: McpContext = {
      sourceJobId: c.id,
      organizationId: c.organization_id,
      role: "ai_operator",
      actor: { type: "ai_agent", id: a.id, agent_id: a.id, role: "ai_operator", api_token_id: token.id },
      apiTokenId: token.id,
      requestId: c.id,
      supabase: admin,
    };
    const auth: McpAuthResult = {
      organizationId: c.organization_id,
      role: "ai_operator",
      actor: ctx.actor,
      apiTokenId: token.id,
      scopes: ["mcp:read", "mcp:write", "actor:ai_agent"],
    };

    const tools = deps.montar({
      supabase: admin,
      ctx,
      auth,
      toolIds: [c.tool_name],
      handoffToolEnabled: false,
      proposalAiDraftEnabled: v.proposal_ai_draft_enabled ?? false,
      handoffSignal: { triggered: false },
      pipelineIds: v.pipeline_ids ?? [],
      modulosLigados: await deps.modulos(admin),
      capacidadesLigadas: await deps.capacidades(admin, c.organization_id),
      ...(c.contact_id ? { contatoDoTurno: c.contact_id } : {}),
      ...(c.contact_id && c.conversation_id ? { conversaDoTurno: c.conversation_id } : {}),
      aprovacaoDeConfirmacao: { argsHash: c.args_hash },
      // Defesa em profundidade: a mesma passada final do turno também tira a desligada.
      ...(desligadas.size > 0 ? { desligadas } : {}),
      // Só do Operador: a mesma régua de escopo que ele teria no turno dele.
      ...(doOperador && !doConversador ? { papelDoTurno: "operador" as const } : {}),
    });
    const ferramenta = tools[c.tool_name];
    if (!ferramenta?.execute) return { ok: false, codigo: "ferramenta_indisponivel" };

    const resultado = await ferramenta.execute(c.args, {
      toolCallId: `confirmacao-${c.id}`,
      messages: [],
      context: {},
    });
    const recusa = codigoDaRecusa(resultado);
    return recusa === null ? { ok: true } : { ok: false, codigo: recusa.slice(0, 120) };
  } catch (err) {
    logger.warn("ferramenta aprovada não executou", {
      organization_id: c.organization_id,
      tool_name: c.tool_name,
      erro: err instanceof Error ? err.message.slice(0, 200) : "desconhecido",
    });
    return { ok: false, codigo: "erro_interno" };
  } finally {
    if (tokenId) {
      try {
        await deps.revogar(tokenId, c.organization_id);
      } catch {
        // O token expira sozinho pelo TTL curto; revogar é higiene.
      }
    }
  }
}
