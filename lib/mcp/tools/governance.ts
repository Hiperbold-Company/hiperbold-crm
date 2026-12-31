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
import { FalhaInternaError } from "@/lib/mcp/falha-interna";
import { z } from "zod";

import { recusaPessoalNaEscrita } from "@/app/api/v1/leads/_handler";
import { audit } from "@/lib/audit";
import { conversationTagSchema } from "@/lib/schemas/messaging";
import {
  AVISO_DE_REMOCAO_RECUSADA,
  aplicarEtiquetas,
  avisosDaRegua,
  decidirEtiquetasDaIa,
  separarRemocaoDaIa,
  sugerirEtiquetasDaIa,
} from "@/lib/tags/aplicar-etiquetas";
import { getQueueStatus } from "@/lib/routing/queue";
import { ehUuidDeAterro } from "../uuid-de-aterro";
import type { McpContext } from "../types";
import type { McpToolDefinition } from "../types";
import { PESSOA_NAO_RECEBE, recusouPorNaoReceber } from "@/lib/team/recebe-atendimento";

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
  /**
   * O dono que o chamador viu. Ausente = não conferir; `null` = "sem dono".
   *
   * O uuid de aterro (todo zeros/efes) é RECUSADO aqui: num campo opcional a
   * higiene da fronteira (`uuid-de-aterro.ts`) apagaria a chave, e a conferência
   * pedida viraria "não conferir" em silêncio.
   */
  expected_assigned_to_user_id: z
    .string()
    .uuid()
    .refine((v) => !ehUuidDeAterro(v), {
      message: "omita expected_assigned_to_user_id para não conferir, ou mande null para 'sem dono'.",
    })
    .nullable()
    .optional()
    .describe(
      "Opcional. Só grava se o dono atual for este (null = sem dono); senão, erro assignment_conflict. Omita para não conferir.",
    ),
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
    if (convErr) throw new FalhaInternaError(convErr.message);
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

    // O chamador disse quem esperava encontrar, e não é quem está: nada é
    // gravado. DEPOIS da idempotência de propósito — repetir um pedido que já
    // valeu encontra o alvo como dono, e isso é sucesso, não conflito.
    const esperado = parsed.expected_assigned_to_user_id;
    if (esperado !== undefined && esperado !== currentOwner) {
      throw new Error("assignment_conflict");
    }

    // fn_conversation_assign: UPDATE + assignment event na MESMA transação; RAISE
    // (guard INB-06a) se destino não é membro ativo da org. p_enforce_expected=
    // true com o dono que ACABAMOS de ler ⇒ optimistic lock: sob CORRIDA (dois
    // assigns idênticos leem o mesmo dono antigo), o 1º vence (1 evento) e o 2º
    // vê o dono já mudado (v_from ≠ expected) ⇒ 0 rows, SEM evento duplicado.
    // Com o dono ESPERADO pelo chamador, é ele que vai para o lock.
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
      p_expected_assignee: esperado !== undefined ? esperado : currentOwner,
      p_enforce_expected: true,
      p_source_job_id: ctx.sourceJobId ?? null,
    });
    if (recusouPorNaoReceber(assignErr)) throw new Error(PESSOA_NAO_RECEBE);
    if (assignErr) throw new FalhaInternaError(assignErr.message);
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
    "(o retorno separa aplicadas, sugeridas e recusadas — não diga ao cliente que marcou o que só foi sugerido). " +
    "Remover, para agente de IA: só as marcadas ia_aplica; as demais voltam em remocoes_recusadas " +
    "(a etiqueta mora no contato e vale para todos os negócios dele — não diga ao cliente que tirou).",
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

    // Contato PESSOAL (spec 21) sai da operação: nenhuma etiqueta nele, nem
    // pelo negócio dele — a mesma recusa 403 do PATCH do negócio e do contato.
    if (input.target_kind !== "conversation") {
      let contatoDoAlvo: string | null = input.target_kind === "contact" ? input.target_id : null;
      if (input.target_kind === "lead") {
        const { data: negocio, error: negocioErr } = await ctx.supabase
          .from("crm_leads")
          .select("contact_id")
          .eq("id", input.target_id)
          .eq("organization_id", ctx.organizationId)
          .maybeSingle();
        if (negocioErr) throw new FalhaInternaError(negocioErr.message);
        contatoDoAlvo = (negocio as { contact_id?: string | null } | null)?.contact_id ?? null;
      }
      await recusaPessoalNaEscrita(
        ctx.supabase,
        { organization_id: ctx.organizationId, actor: ctx.actor, requestId: ctx.requestId },
        contatoDoAlvo,
      );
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

    // Pessoa e token de integração (n8n) aplicam e removem como sempre.
    if (ctx.actor.type !== "ai_agent") {
      const { tags } = await aplicarEtiquetas({ ...base, adicionar: addTags, remover: removeTags });
      return { target_kind: input.target_kind, target_id: input.target_id, tags };
    }

    // ── AGENTE DE IA — remover: só as marcadas "IA aplica sozinha" ─────────
    // A etiqueta mora no contato: tirar tira de todos os negócios da pessoa.
    // Com a régua ativa, a IA não desfaz o que a equipe marcou; o resto volta
    // como recusado, com aviso (não há fila de sugestão de remoção).
    const remocao = await separarRemocaoDaIa(ctx.supabase, ctx.organizationId, removeTags);
    const remocaoRecusada =
      remocao.recusadas.length > 0
        ? { remocoes_recusadas: remocao.recusadas, aviso_remocao: AVISO_DE_REMOCAO_RECUSADA }
        : {};
    if (addTags.length === 0) {
      if (remocao.remover.length === 0) {
        return { target_kind: input.target_kind, target_id: input.target_id, removidas: [], ...remocaoRecusada };
      }
      const { tags } = await aplicarEtiquetas({ ...base, adicionar: [], remover: remocao.remover });
      return { target_kind: input.target_kind, target_id: input.target_id, tags, ...remocaoRecusada };
    }

    // ── AGENTE DE IA (migration 1046) ──────────────────────────────────────
    // No vocabulário e marcada "IA aplica sozinha" → aplica; do vocabulário e
    // desmarcada → sugestão em IA › Sugestões; fora do vocabulário → recusada.
    // Empresa no visual antigo (ou imagem antes da migration): aplica como antes.
    const decisao = await decidirEtiquetasDaIa(ctx.supabase, ctx.organizationId, addTags);
    if (!decisao.ativa) {
      const { tags } = await aplicarEtiquetas({ ...base, adicionar: addTags, remover: remocao.remover });
      return { target_kind: input.target_kind, target_id: input.target_id, tags, ...remocaoRecusada };
    }
    const { aplicar, sugerir, recusar } = decisao;

    let tags: string[] | null = null;
    if (aplicar.length > 0 || remocao.remover.length > 0) {
      tags = (await aplicarEtiquetas({ ...base, adicionar: aplicar, remover: remocao.remover })).tags;
    }
    const s = await sugerirEtiquetasDaIa({ ...base, tags: sugerir });
    if (s.tags) tags = s.tags;

    return {
      target_kind: input.target_kind,
      target_id: input.target_id,
      ...(tags ? { tags } : {}),
      aplicadas: [...aplicar, ...s.jaTinha, ...s.aplicadasSemFila],
      sugeridas: s.sugeridas,
      recusadas: recusar,
      ...(s.recusadasPelaEquipe.length > 0 ? { recusadas_pela_equipe: s.recusadasPelaEquipe } : {}),
      ...avisosDaRegua({ sugeridas: s.sugeridas, recusadas: recusar, recusadasPelaEquipe: s.recusadasPelaEquipe }),
      ...remocaoRecusada,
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
