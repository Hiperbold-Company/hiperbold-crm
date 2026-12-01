/**
 * MCP tools de governança de atendimento (G6-01, spec 13 §6).
 *
 * Superfície para agentes externos (Vendaval):
 *   - crm_assign_conversation — atribui/transfere/libera (reuso de fn_conversation_assign)
 *   - crm_manage_tags         — add/remove tags em conversation|contact|lead (validação G3-05)
 *   - crm_get_queue_status    — snapshot da fila da org (read-only)
 *
 * org SEMPRE do ctx (fonte confiável), NUNCA do input. Escrita → audit dedicado
 * (além do mcp.tool_called que o server core já emite). Cross-org negado: fn
 * guard INB-06a (assign) e filtro organization_id explícito (tags).
 */
import { z } from "zod";

import { audit } from "@/lib/audit";
import { conversationTagSchema } from "@/lib/schemas/messaging";
import { classificarEtiquetasDaIa } from "@/lib/tags/ia-aplica";
import {
  aplicarEtiquetas,
  registrarSugestoesDeEtiqueta,
  vocabularioDaIa,
} from "@/lib/tags/aplicar-etiquetas";
import { getQueueStatus } from "@/lib/routing/queue";
import type { McpContext } from "../types";
import type { McpToolDefinition } from "../types";

/** Payload de auditoria a partir do ator do ctx (user humano ou ai_agent). */
function actorAudit(ctx: McpContext): {
  actorUserId: string | null;
  metadataActor: Record<string, unknown>;
} {
  const actor = ctx.actor;
  if (actor.type === "user") {
    return { actorUserId: actor.id, metadataActor: { actor_type: "user" } };
  }
  return {
    actorUserId: null,
    metadataActor: { actor_type: actor.type, actor_id: actor.id },
  };
}

// ---------------------------------------------------------------------------
// crm_assign_conversation
// ---------------------------------------------------------------------------

const assignInputShape = {
  conversation_id: z.string().uuid(),
  /** null = release (volta à fila). */
  to_user_id: z.string().uuid().nullable().default(null),
  reason: z.enum(["transfer", "release"]).default("transfer"),
};

/** Cross-field: release ⇔ to_user_id null; transfer ⇔ to_user_id preenchido. */
const assignObject = z
  .object(assignInputShape)
  .refine((d) => (d.to_user_id === null) === (d.reason === "release"), {
    message: "release exige to_user_id null; transfer exige to_user_id.",
  });

export const crmAssignConversation: McpToolDefinition<typeof assignInputShape> = {
  name: "crm_assign_conversation",
  description:
    "Atribui/transfere uma conversa a um atendente (reason='transfer', to_user_id preenchido) " +
    "ou libera de volta à fila (reason='release', to_user_id null). Grava assignment event " +
    "auditado. Recusa destino de outra org (guard de membership). Idempotente: se a conversa " +
    "já está no estado alvo, retorna sucesso sem duplicar evento. Atribuir não interrompe o seu " +
    "próprio turno: pode ser chamada junto com a passagem para uma pessoa, em qualquer ordem.",
  inputSchema: assignInputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const parsed = assignObject.parse(input);

    // Defesa em profundidade — service role bypassa RLS: a conversa TEM que ser da org.
    const { data: conv, error: convErr } = await ctx.supabase
      .from("conversations")
      .select("id, organization_id, assigned_to_user_id")
      .eq("id", parsed.conversation_id)
      .eq("organization_id", ctx.organizationId)
      .maybeSingle();
    if (convErr) throw new Error(convErr.message);
    if (!conv) throw new Error("conversation_not_found");

    const currentOwner = conv.assigned_to_user_id ?? null;

    // Idempotência por (conversation_id, to, reason) — REPLAY (comando repetido
    // após o 1º já ter aplicado): a conversa JÁ está no dono alvo ⇒ nada a mudar,
    // retorna sucesso sem novo assignment event.
    if (currentOwner === parsed.to_user_id) {
      return {
        assigned: true,
        conversation_id: parsed.conversation_id,
        assigned_to_user_id: parsed.to_user_id,
        reason: parsed.reason,
        idempotent: true,
      };
    }

    // fn_conversation_assign: UPDATE + assignment event na MESMA transação; RAISE
    // (guard INB-06a) se destino não é membro ativo da org. p_enforce_expected=
    // true com o dono que ACABAMOS de ler ⇒ optimistic lock: sob CORRIDA (dois
    // assigns idênticos leem o mesmo dono antigo), o 1º vence (1 evento) e o 2º
    // vê o dono já mudado (v_from ≠ expected) ⇒ 0 rows, SEM evento duplicado.
    //
    // `p_source_job_id` (#3926): o turno DIZ que foi ele quem atribuiu, e o
    // gatilho de assumir poupa esse job em vez de revogá-lo. Vem de
    // `ctx.sourceJobId` — campo que o runtime injeta e o modelo NÃO escreve —,
    // então é nulo em toda chamada de fora do turno (rota MCP, Inbox, automação)
    // e o comportamento delas não muda. Sem isso, o próprio turno era marcado
    // `failed`/`conversation_command_taken` e a passagem e a mudança de etapa
    // que vinham depois morriam na guarda de fronteira.
    const { data: rows, error: assignErr } = await ctx.supabase.rpc("fn_conversation_assign", {
      p_organization_id: ctx.organizationId,
      p_conversation_id: parsed.conversation_id,
      p_to_user_id: parsed.to_user_id,
      p_reason: parsed.reason,
      p_expected_assignee: currentOwner,
      p_enforce_expected: true,
      p_source_job_id: ctx.sourceJobId ?? null,
    });
    if (assignErr) throw new Error(assignErr.message);
    if (!Array.isArray(rows) || rows.length === 0) {
      // 0 rows = perdeu o optimistic lock. Re-lê: se o dono já é o alvo, foi a
      // corrida idêntica (sibling aplicou) ⇒ idempotente. Senão, outro assign
      // concorrente venceu com destino diferente ⇒ conflito.
      const { data: recheck } = await ctx.supabase
        .from("conversations")
        .select("assigned_to_user_id")
        .eq("id", parsed.conversation_id)
        .eq("organization_id", ctx.organizationId)
        .maybeSingle();
      if (recheck && (recheck.assigned_to_user_id ?? null) === parsed.to_user_id) {
        return {
          assigned: true,
          conversation_id: parsed.conversation_id,
          assigned_to_user_id: parsed.to_user_id,
          reason: parsed.reason,
          idempotent: true,
        };
      }
      throw new Error("assignment_conflict");
    }

    const a = actorAudit(ctx);
    await audit({
      action: parsed.reason === "release" ? "conversation.released" : "conversation.transferred",
      actorUserId: a.actorUserId,
      actorApiTokenId: ctx.apiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "conversation",
      resourceId: parsed.conversation_id,
      requestId: ctx.requestId,
      metadata: { ...a.metadataActor, to_user_id: parsed.to_user_id, reason: parsed.reason, via: "mcp" },
    });

    return {
      assigned: true,
      conversation_id: parsed.conversation_id,
      assigned_to_user_id: parsed.to_user_id,
      reason: parsed.reason,
      idempotent: false,
    };
  },
};

// ---------------------------------------------------------------------------
// crm_manage_tags
// ---------------------------------------------------------------------------

const tagsInputShape = {
  target_kind: z.enum(["conversation", "contact", "lead"]),
  target_id: z.string().uuid(),
  add: z.array(z.string()).optional(),
  remove: z.array(z.string()).optional(),
};

export const crmManageTags: McpToolDefinition<typeof tagsInputShape> = {
  name: "crm_manage_tags",
  description:
    "Adiciona/remove tags em uma conversation, contact ou lead. Tags são normalizadas " +
    "(lowercase, trim, ≤40 chars cada, ≤20 no total). Informe ao menos um de add/remove. " +
    "Recusa alvo de outra org. Para agente de IA: só etiquetas do vocabulário (crm_list_tags); " +
    "as marcadas ia_aplica entram direto, as demais viram SUGESTÃO para a equipe aprovar " +
    "(o retorno separa aplicadas, sugeridas e recusadas — não diga ao cliente que marcou o que só foi sugerido).",
  inputSchema: tagsInputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const addTags = [...new Set((input.add ?? []).map((t) => conversationTagSchema.parse(t)))];
    const removeTags = [...new Set((input.remove ?? []).map((t) => conversationTagSchema.parse(t)))];
    if (addTags.length === 0 && removeTags.length === 0) {
      throw new Error("informe ao menos uma tag em add ou remove");
    }

    const base = {
      supabase: ctx.supabase,
      organizationId: ctx.organizationId,
      requestId: ctx.requestId,
      actor: ctx.actor,
      apiTokenId: ctx.apiTokenId,
      alvo: input.target_kind,
      alvoId: input.target_id,
      via: "mcp" as const,
    };

    // Pessoa e token de integração (n8n) aplicam como sempre; remover segue
    // direto para todo mundo, IA inclusive (a régua da 1046 fala só de pôr).
    if (ctx.actor.type !== "ai_agent" || addTags.length === 0) {
      const { tags } = await aplicarEtiquetas({ ...base, adicionar: addTags, remover: removeTags });
      return { target_kind: input.target_kind, target_id: input.target_id, tags };
    }

    // ── AGENTE DE IA (migration 1046) ──────────────────────────────────────
    // Marcada "IA aplica sozinha" → aplica; do vocabulário e desmarcada →
    // sugestão em IA › Sugestões; fora do vocabulário → recusada. Remover segue direto.
    const vocabulario = await vocabularioDaIa(ctx.supabase, ctx.organizationId, addTags);
    // Empresa no visual antigo: sem a tela da marca nem a fila, a IA aplica como antes.
    if (!vocabulario.ativa) {
      const { tags } = await aplicarEtiquetas({ ...base, adicionar: addTags, remover: removeTags });
      return { target_kind: input.target_kind, target_id: input.target_id, tags };
    }
    const { aplicar, sugerir, recusar } = classificarEtiquetasDaIa(
      addTags,
      vocabulario.iaAplica,
      vocabulario.noVocabulario,
    );

    let tags: string[] | null = null;
    if (aplicar.length > 0 || removeTags.length > 0) {
      tags = (await aplicarEtiquetas({ ...base, adicionar: aplicar, remover: removeTags })).tags;
    }
    let sugeridas: string[] = [];
    let jaTinha: string[] = [];
    if (sugerir.length > 0) {
      const r = await registrarSugestoesDeEtiqueta(ctx.supabase, {
        organizationId: ctx.organizationId,
        alvo: input.target_kind,
        alvoId: input.target_id,
        tags: sugerir,
        agentId: ctx.actor.agent_id ?? null,
      });
      sugeridas = [...r.registradas, ...r.jaPendentes];
      jaTinha = r.jaTinha;
      if (r.registradas.length > 0) {
        await audit({
          action: "tag_suggestion.created",
          actorUserId: null,
          actorApiTokenId: ctx.apiTokenId,
          organizationId: ctx.organizationId,
          resourceType: input.target_kind,
          resourceId: input.target_id,
          requestId: ctx.requestId,
          metadata: { actor_type: "ai_agent", actor_id: ctx.actor.id, tags: r.registradas, via: "mcp" },
        });
      }
    }

    return {
      target_kind: input.target_kind,
      target_id: input.target_id,
      ...(tags ? { tags } : {}),
      aplicadas: [...aplicar, ...jaTinha],
      sugeridas,
      recusadas: recusar,
      ...(sugeridas.length > 0
        ? { aviso: "As sugeridas NÃO foram aplicadas: a equipe decide em IA › Sugestões." }
        : {}),
      ...(recusar.length > 0
        ? { aviso_recusadas: "Fora do vocabulário da organização. Use só etiquetas de crm_list_tags." }
        : {}),
    };
  },
};

// ---------------------------------------------------------------------------
// crm_get_queue_status
// ---------------------------------------------------------------------------

const queueInputShape = {};

export const crmGetQueueStatus: McpToolDefinition<typeof queueInputShape> = {
  name: "crm_get_queue_status",
  description:
    "Snapshot da fila de atendimento da org: queue_size (conversas sem dono e abertas), " +
    "avg_wait_seconds (espera média desde a última mensagem do cliente) e " +
    "online_eligible_count (atendentes que podem puxar da fila agora). Read-only.",
  inputSchema: queueInputShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (_input, ctx) => {
    return getQueueStatus(ctx.supabase, ctx.organizationId, new Date());
  },
};
