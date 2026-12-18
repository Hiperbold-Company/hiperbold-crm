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
import { atualizarSettingDaOrganizacao } from "@/lib/organizations/atualizar-setting";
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
  const salvo = await atualizarSettingDaOrganizacao(createAdminClient(), authz.org.orgId, ["calendly", "enabled"], parsed.data.enabled);
  if (!salvo.ok) {
    return salvo.motivo === "organizacao_nao_encontrada"
      ? fail("not_found", "Organização não encontrada.", 404, { requestId })
      : fail("internal_error", "Não foi possível salvar.", 500, { requestId });
  }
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
