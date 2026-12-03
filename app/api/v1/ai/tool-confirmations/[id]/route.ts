/**
 * POST /api/v1/ai/tool-confirmations/[id] — a equipe decide sobre a chamada de ferramenta que o
 * agente de IA quis fazer (Leva 4, migration 1049).
 *
 *   body: { decision: "approve" | "dismiss", revisao: <sha256 dos argumentos que a tela viu>, motivo? }
 *
 * - `approve` executa a ferramenta no servidor pela MESMA ponte do turno, com os argumentos
 *   gravados (`executarFerramentaAprovada`), e o estado atual é revalidado ali (agente publicado,
 *   ferramenta ainda no agente, escopos do contato, do negócio e do funil).
 * - `dismiss` só registra, com motivo opcional.
 * As duas decisões são auditadas; o motivo é texto livre e mora só na tabela.
 *
 * ⚠️ A TRAVA É O UPDATE condicionado a `status = 'pending'` E `args_hash = revisao`: quem perde a
 * corrida (colega decidiu antes) recebe 409 e nada executa duas vezes; a tela que mostrava outros
 * argumentos também recebe 409.
 *
 * ⚠️ VENCIDA (7 dias, `pendenteVencida`) não executa: aprovar grava `failed` com `vencida`.
 * ⚠️ OS ARGUMENTOS FINAIS precisam ser os aprovados: se a ponte os reescreve (negócio aberto
 * mudou, escopo), a ferramenta não roda e o código é `argumentos_mudaram`.
 *
 * ⚠️ APROVADA E NÃO EXECUTADA VIRA `failed`, terminal. Não volta a pendente como a sugestão de
 * etiqueta: uma escrita de ferramenta pode ter acontecido pela metade, e reaprovar repetiria.
 *
 * Papel: `manager` — aprovar executa uma escrita como o agente de IA. A organização vem da sessão;
 * o cliente admin só escreve com `organization_id` filtrado.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, falhaInterna, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { executarFerramentaAprovada } from "@/lib/ai/confirmacao/executar";
import { pendenteVencida } from "@/lib/ai/confirmacao/ferramentas";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

const Body = z
  .object({
    decision: z.enum(["approve", "dismiss"]),
    revisao: z.string().regex(/^[0-9a-f]{64}$/),
    /** Por que recusou — o laço de retorno. */
    motivo: z.string().trim().max(300).optional(),
  })
  .strict();

interface Linha {
  id: string;
  organization_id: string;
  tool_name: string;
  args: Record<string, unknown> | null;
  args_hash: string;
  contact_id: string | null;
  conversation_id: string | null;
  status: string;
  proposed_by_agent_id: string | null;
  proposed_at: string;
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await ctx.params;
  const authz = await requireRole("manager", { requestId, resource: "ai_tool_confirmations" });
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
  const { decision, revisao, motivo } = parsed.data;

  const supabase = await createClient();
  const { data: lida, error: lerErr } = await supabase
    .from("ai_tool_confirmations")
    .select("id, organization_id, tool_name, args, args_hash, contact_id, conversation_id, status, proposed_by_agent_id, proposed_at")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (lerErr) return falhaInterna("internal", lerErr, { requestId });
  if (!lida) return fail("not_found", t("Sugestão não encontrada."), 404, { requestId });
  const c = lida as Linha;
  if (c.status !== "pending") {
    return fail("state_conflict", t("Esta sugestão já foi decidida."), 409, { requestId });
  }
  if (c.args_hash !== revisao) {
    return fail("state_conflict", t("Esta sugestão mudou desde que você abriu. Recarregue a lista."), 409, {
      requestId,
    });
  }

  // O contato tem de ser visível para QUEM decide (client da sessão — a RLS aplica o
  // `visibility_mode`), para aprovar e para recusar.
  if (c.contact_id) {
    const { data: visivel, error: visErr } = await supabase
      .from("contacts")
      .select("id")
      .eq("id", c.contact_id)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (visErr) return falhaInterna("internal", visErr, { requestId });
    if (!visivel) {
      return fail("not_found", t("O registro desta sugestão não está mais disponível."), 404, { requestId });
    }
  }

  const admin = createAdminClient();
  const agora = new Date().toISOString();
  // Vencida (7 dias) não roda: aprovar registra `failed` com o código `vencida`.
  const vencida = decision === "approve" && pendenteVencida(c.proposed_at);
  // A trava: só a pendente com a revisão que a tela viu vira decidida. Zero linhas = alguém decidiu antes.
  const { data: travada, error: travaErr } = await admin
    .from("ai_tool_confirmations")
    .update({
      status: vencida ? "failed" : decision === "approve" ? "approved" : "dismissed",
      decided_at: agora,
      decided_by_user_id: authz.user.id,
      motivo_recusa: decision === "dismiss" ? (motivo || null) : null,
      ...(vencida ? { resultado_codigo: "vencida" } : {}),
    })
    .eq("id", id)
    .eq("organization_id", orgId)
    .eq("status", "pending")
    .eq("args_hash", revisao)
    .select("id");
  if (travaErr) return falhaInterna("internal", travaErr, { requestId });
  if (!travada || travada.length === 0) {
    return fail("state_conflict", t("Esta sugestão já foi decidida."), 409, { requestId });
  }

  const metadata = {
    tool_name: c.tool_name,
    agent_id: c.proposed_by_agent_id,
    conversation_id: c.conversation_id,
  };

  if (decision === "dismiss") {
    void audit({
      action: "ai_tool_confirmation.dismissed",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "ai_tool_confirmation",
      resourceId: id,
      requestId,
      // O motivo é texto livre da equipe: mora só na tabela, nunca no audit log.
      metadata,
    });
    return ok({ id, status: "dismissed" }, { requestId });
  }

  if (vencida) {
    void audit({
      action: "ai_tool_confirmation.failed",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "ai_tool_confirmation",
      resourceId: id,
      requestId,
      metadata: { ...metadata, resultado: "vencida" },
    });
    return ok({ id, status: "failed", resultado_codigo: "vencida" }, { requestId });
  }

  const desfecho = await executarFerramentaAprovada(admin, {
    id: c.id,
    organization_id: orgId,
    tool_name: c.tool_name,
    args: c.args ?? {},
    args_hash: c.args_hash,
    contact_id: c.contact_id,
    conversation_id: c.conversation_id,
    proposed_by_agent_id: c.proposed_by_agent_id,
  });
  const codigo = desfecho.ok ? "ok" : desfecho.codigo;
  const { error: gravaErr } = await admin
    .from("ai_tool_confirmations")
    .update(desfecho.ok ? { resultado_codigo: codigo } : { status: "failed", resultado_codigo: codigo })
    .eq("id", id)
    .eq("organization_id", orgId)
    .eq("status", "approved");
  if (gravaErr) logger.warn("desfecho da confirmação de ferramenta não gravado", { id, error: gravaErr.message });

  void audit({
    action: desfecho.ok ? "ai_tool_confirmation.approved" : "ai_tool_confirmation.failed",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "ai_tool_confirmation",
    resourceId: id,
    requestId,
    metadata: { ...metadata, resultado: codigo },
  });
  return ok({ id, status: desfecho.ok ? "approved" : "failed", resultado_codigo: codigo }, { requestId });
}
