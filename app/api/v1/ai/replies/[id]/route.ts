import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { NextRequest } from "next/server";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { TEXTO_RETOMADA_SEM_NEGOCIO } from "@/lib/agent-engine/agent/sugestao-de-resposta";
import {
  MOTIVO_RETOMADA_SEM_NEGOCIO,
  registrarSugestaoEncerrada,
  retomadasEncerradasDaSugestao,
} from "@/lib/atendimento/negocio-da-retomada";
import { logger } from "@/lib/logger";
const input = z.object({
  action: z.enum(["approve", "reject"]),
  revision: z.string().regex(/^\d+$/),
  body: z.string().trim().min(1).max(12000).optional(),
  feedback: z.string().max(1000).optional(),
});

/**
 * A sugestão é de uma retomada cujo negócio fechou? Então ela se encerra aqui, com o
 * motivo, e a pessoa fica sabendo no clique. Quem garante é o envio, que confere de
 * novo (`send-message.ts`): sem conseguir ler, a aprovação segue. A leitura pela
 * sessão (RLS) vem antes: quem não vê a conversa não encerra nada.
 */
async function recusarRetomadaSemNegocio(
  db: Awaited<ReturnType<typeof createClient>>,
  alvo: { organizationId: string; draftId: string; revision: string },
): Promise<boolean> {
  try {
    const { data } = await db
      .from("ai_reply_drafts")
      .select("id")
      .eq("organization_id", alvo.organizationId)
      .eq("id", alvo.draftId)
      .eq("status", "pending")
      .eq("revision", alvo.revision)
      .maybeSingle();
    if (!data) return false;
    const pool = getRequestPool();
    const encerradas = await retomadasEncerradasDaSugestao(pool, alvo);
    if (encerradas.length === 0) return false;
    // O UPDATE condicional decide a corrida: se outra pessoa já decidiu, quem responde é
    // `fn_reply_action`, e o histórico não ganha uma recusa que não houve.
    const { rowCount } = await pool.query(
      `update ai_reply_drafts set status = 'failed', error_code = $4, revision = revision + 1, updated_at = now()
        where organization_id = $1 and id = $2 and revision::text = $3 and status = 'pending'`,
      [alvo.organizationId, alvo.draftId, alvo.revision, MOTIVO_RETOMADA_SEM_NEGOCIO],
    );
    if (rowCount !== 1) return false;
    // Encerrada: falhar no registro não desfaz a recusa.
    await registrarSugestaoEncerrada(pool, encerradas, logger).catch((error: unknown) =>
      logger.warn("sugestão de retomada encerrada sem o registro no negócio", {
        organization_id: alvo.organizationId,
        draft_id: alvo.draftId,
        error: (error instanceof Error ? error.message : String(error)).slice(0, 200),
      }),
    );
    return true;
  } catch (error) {
    logger.warn("retomada não conferida na aprovação da sugestão", {
      organization_id: alvo.organizationId,
      draft_id: alvo.draftId,
      error: (error instanceof Error ? error.message : String(error)).slice(0, 200),
    });
    return false;
  }
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const requestId = randomUUID(),
    auth = await requireRole("agent", { requestId, resource: "conversations" });
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params,
    parsed = input.safeParse(await req.json().catch(() => null));
  if (!z.uuid().safeParse(id).success || !parsed.success)
    return fail("validation_failed", "Campos inválidos.", 422, { requestId });
  const db = await createClient(),
    p = parsed.data;
  if (
    p.action === "approve" &&
    (await recusarRetomadaSemNegocio(db, { organizationId: auth.org.orgId, draftId: id, revision: p.revision }))
  ) {
    void audit({
      action: "ai_reply.closed_without_deal",
      actorUserId: auth.user.id,
      organizationId: auth.org.orgId,
      resourceType: "ai_reply_draft",
      resourceId: id,
      requestId,
    });
    return fail(MOTIVO_RETOMADA_SEM_NEGOCIO, TEXTO_RETOMADA_SEM_NEGOCIO, 409, { requestId });
  }
  const { data, error } = await db.rpc("fn_reply_action", {
    p_org: auth.org.orgId,
    p_id: id,
    p_revision: p.revision,
    p_action: p.action,
    p_body: p.body ?? null,
    p_feedback: p.feedback ?? null,
  });
  if (error) {
    const conflict = error.message.includes("stale") || error.message.includes("conflict");
    return fail(
      conflict ? "reply_context_stale" : "reply_not_authorized",
      conflict
        ? "A conversa mudou. Sua edição foi preservada; gere e revise uma nova sugestão."
        : "Não foi possível autorizar esta resposta.",
      conflict ? 409 : 403,
      { requestId },
    );
  }
  void audit({
    action: p.action === "approve" ? "ai_reply.approved" : "ai_reply.rejected",
    actorUserId: auth.user.id,
    organizationId: auth.org.orgId,
    resourceType: "ai_reply_draft",
    resourceId: id,
    requestId,
  });
  return ok(
    { job_id: data, status: p.action === "approve" ? "approved" : "dismissed" },
    { requestId },
  );
}
