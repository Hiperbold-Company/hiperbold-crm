/**
 * POST /api/v1/tag-suggestions/[id] — a equipe decide sobre a etiqueta que o
 * agente de IA sugeriu (C20 do v49, migration 1046): `accept` aplica a etiqueta,
 * `dismiss` recusa. **As duas decisões são auditadas** — recusar é o sinal de
 * onde a IA erra ao etiquetar.
 *
 * ⚠️ A TRAVA É O `eq("status","pending")` DENTRO DO UPDATE: quem perde a corrida
 * (colega decidiu antes) recebe 409, nunca uma segunda aplicação.
 *
 * ⚠️ DECIDIR REVALIDA: o alvo ainda tem de ser visível para QUEM decide (client
 * da sessão, RLS — aprovar e recusar) e, para aprovar, a etiqueta ainda tem de
 * estar no vocabulário da tela. A
 * aplicação passa pela MESMA porta do `crm_manage_tags` (`aplicarEtiquetas`):
 * normalização, teto de 20, audit e evento "ganhou tag".
 *
 * A organização vem da sessão; o cliente admin só escreve com `organization_id`
 * filtrado.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, falhaInterna, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { conversationTagSchema } from "@/lib/schemas/messaging";
import { aplicarEtiquetas, vocabularioDaIa, type AlvoDeEtiqueta } from "@/lib/tags/aplicar-etiquetas";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

const Body = z.object({
  decision: z.enum(["accept", "dismiss"]),
  /** Por que recusou — o laço de retorno. */
  motivo: z.string().trim().max(300).optional(),
});

const TABELA: Record<AlvoDeEtiqueta, "contacts" | "crm_leads" | "conversations"> = {
  contact: "contacts",
  lead: "crm_leads",
  conversation: "conversations",
};

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await ctx.params;
  // Mesmo piso da decisão de próxima ação: `viewer` vê a sugestão, não decide.
  const authz = await requireRole("agent", { requestId, resource: "crm_leads" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  if (!z.string().uuid().safeParse(id).success) {
    return fail("not_found", t("Sugestão não encontrada."), 404, { requestId });
  }
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Corpo inválido."), 422, {
      requestId,
      details: { issues: parsed.error.issues },
    });
  }
  const { decision, motivo } = parsed.data;

  const supabase = await createClient();
  const { data: sugestao, error: lerErr } = await supabase
    .from("ai_tag_suggestions")
    .select("id, tag, status, contact_id, lead_id, conversation_id, proposed_by_agent_id")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (lerErr) return falhaInterna("internal", lerErr, { requestId });
  if (!sugestao) return fail("not_found", t("Sugestão não encontrada."), 404, { requestId });
  const s = sugestao as {
    id: string;
    tag: string;
    status: string;
    contact_id: string | null;
    lead_id: string | null;
    conversation_id: string | null;
    proposed_by_agent_id: string | null;
  };
  if (s.status !== "pending") {
    return fail("state_conflict", t("Esta sugestão já foi decidida."), 409, { requestId });
  }
  const alvo: AlvoDeEtiqueta = s.lead_id ? "lead" : s.contact_id ? "contact" : "conversation";
  const alvoId = (s.lead_id ?? s.contact_id ?? s.conversation_id) as string;
  const admin = createAdminClient();
  const metadata = { tag: s.tag, alvo, alvo_id: alvoId, proposed_by_agent_id: s.proposed_by_agent_id };

  // Revalida ANTES de travar, para APROVAR E PARA RECUSAR: o alvo tem de ser
  // visível para quem decide (client da sessão — a RLS aplica o `visibility_mode`).
  // Sem isto, um atendente no "só os seus" decidia sobre o negócio do colega.
  const { data: visivel, error: visErr } = await supabase
    .from(TABELA[alvo])
    .select("id")
    .eq("id", alvoId)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (visErr) return falhaInterna("internal", visErr, { requestId });
  if (!visivel) return fail("not_found", t("O registro desta sugestão não está mais disponível."), 404, { requestId });

  if (decision === "accept") {
    // …e, para aprovar, a etiqueta ainda tem de existir no vocabulário (pode ter sido excluída).
    const tag = conversationTagSchema.safeParse(s.tag);
    if (!tag.success) return fail("state_conflict", t("A etiqueta não está mais no vocabulário."), 409, { requestId });
    try {
      const vocabulario = await vocabularioDaIa(admin, orgId, [tag.data], { mesmoInativa: true });
      if (!vocabulario.noVocabulario.has(tag.data)) {
        return fail("state_conflict", t("A etiqueta não está mais no vocabulário."), 409, { requestId });
      }
    } catch (err) {
      return falhaInterna("internal", err, { requestId });
    }
  }

  // A trava: só a pendente vira decidida. Zero linhas = alguém decidiu antes.
  const { data: travada, error: travaErr } = await admin
    .from("ai_tag_suggestions")
    .update({
      status: decision === "accept" ? "accepted" : "dismissed",
      decided_at: new Date().toISOString(),
      decided_by_user_id: authz.user.id,
      motivo_recusa: decision === "dismiss" ? (motivo || null) : null,
    })
    .eq("id", id)
    .eq("organization_id", orgId)
    .eq("status", "pending")
    .select("id");
  if (travaErr) return falhaInterna("internal", travaErr, { requestId });
  if (!travada || travada.length === 0) {
    return fail("state_conflict", t("Esta sugestão já foi decidida."), 409, { requestId });
  }

  if (decision === "dismiss") {
    void audit({
      action: "tag_suggestion.dismissed",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "ai_tag_suggestion",
      resourceId: id,
      requestId,
      // O motivo é texto livre da equipe: mora só na tabela (`motivo_recusa`),
      // nunca no audit log, que é append-only e guardado por 5 anos.
      metadata,
    });
    return ok({ id, status: "dismissed" }, { requestId });
  }

  try {
    const { tags } = await aplicarEtiquetas({
      supabase: admin,
      organizationId: orgId,
      requestId,
      actor: { type: "user", id: authz.user.id },
      apiTokenId: null,
      alvo,
      alvoId,
      adicionar: [s.tag.trim().toLowerCase()],
      remover: [],
      via: "sugestao_aprovada",
      // Duas aprovações simultâneas no mesmo alvo: a junção no banco não perde uma.
      atomica: true,
    });
    void audit({
      action: "tag_suggestion.accepted",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "ai_tag_suggestion",
      resourceId: id,
      requestId,
      metadata,
    });
    return ok({ id, status: "accepted", tags }, { requestId });
  } catch (err) {
    // A aplicação falhou depois da trava (alvo sumiu, teto de 20 etiquetas):
    // a sugestão volta a pendente — aprovada sem etiqueta seria mentira.
    const { error: voltaErr } = await admin
      .from("ai_tag_suggestions")
      .update({ status: "pending", decided_at: null, decided_by_user_id: null })
      .eq("id", id)
      .eq("organization_id", orgId)
      .eq("status", "accepted");
    if (voltaErr?.code === "23505") {
      // Já nasceu outra pendente para o mesmo alvo + etiqueta enquanto esta estava
      // travada. Aprovada sem etiqueta seria mentira, e marcá-la recusada ligaria a
      // trava de 30 dias da IA sem ninguém ter recusado: a linha sai, e a outra
      // pendente segue na fila.
      const { error: apagarErr } = await admin
        .from("ai_tag_suggestions")
        .delete()
        .eq("id", id)
        .eq("organization_id", orgId)
        .eq("status", "accepted");
      if (apagarErr) logger.warn("sugestão de etiqueta não apagada", { id, error: apagarErr.message });
    } else if (voltaErr) {
      logger.warn("sugestão de etiqueta não voltou a pendente", { id, error: voltaErr.message });
    }
    const teto = err instanceof z.ZodError;
    return fail(
      "state_conflict",
      teto
        ? t("O registro já tem o máximo de 20 etiquetas. Tire alguma antes de aprovar.")
        : t("Não foi possível aplicar a etiqueta. Tente de novo."),
      409,
      { requestId },
    );
  }
}
