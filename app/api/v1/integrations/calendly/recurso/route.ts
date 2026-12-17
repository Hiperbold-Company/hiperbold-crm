/**
 * PATCH /api/v1/integrations/calendly/recurso — liga ou desliga o Calendly NESTA
 * empresa (`organizations.settings.calendly.enabled`). Desligado por padrão.
 *
 * Desligar não apaga a conexão: o webhook passa a aceitar e ignorar os avisos,
 * e conectar/ajustar recusam até alguém ligar de novo. Gerente para cima — o
 * mesmo papel que conecta.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const schema = z.object({ enabled: z.boolean() }).strict();

export async function PATCH(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "calendly" });
  if (!authz.ok) return authz.response;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", "Dados inválidos.", 422, { requestId });
  const db = createAdminClient();
  const original = await db.from("organizations").select("settings").eq("id", authz.org.orgId).maybeSingle();
  if (original.error) return fail("internal_error", "Não foi possível salvar.", 500, { requestId });
  if (!original.data) return fail("not_found", "Organização não encontrada.", 404, { requestId });
  const settings = original.data.settings;
  if (settings !== null && (typeof settings !== "object" || Array.isArray(settings))) {
    return fail("conflict", "Confira os campos.", 409, { requestId });
  }
  const atual = (settings ?? {}) as Record<string, unknown>;
  const calendly = atual.calendly;
  const anterior = calendly && typeof calendly === "object" && !Array.isArray(calendly) ? (calendly as Record<string, unknown>) : {};
  let update = db
    .from("organizations")
    .update({ settings: { ...atual, calendly: { ...anterior, enabled: parsed.data.enabled } } })
    .eq("id", authz.org.orgId);
  // CAS do documento inteiro: escrita concorrente nunca perde outra configuração.
  update = settings === null ? update.is("settings", null) : update.filter("settings", "eq", JSON.stringify(settings));
  const salvo = await update.select("id").maybeSingle();
  if (salvo.error) return fail("internal_error", "Não foi possível salvar.", 500, { requestId });
  if (!salvo.data) return fail("conflict", "A configuração mudou. Recarregue a página e tente novamente.", 409, { requestId });
  void audit({
    action: "calendly.enabled_changed",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "organization",
    resourceId: authz.org.orgId,
    requestId,
    metadata: { enabled: parsed.data.enabled },
  });
  return ok({ enabled: parsed.data.enabled }, { requestId });
}
