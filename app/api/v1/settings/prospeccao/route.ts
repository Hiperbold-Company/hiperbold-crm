/**
 * GET   /api/v1/settings/prospeccao — personalização da prospecção (voz e vocabulário).
 * PATCH /api/v1/settings/prospeccao — grava (manager+).
 *
 * Fatia `prospeccao` de `organizations.settings`: só ela é gravada, pelo banco
 * (`atualizarSettingDaOrganizacao`, D-132), e as demais chaves ficam intactas. Sem segredo aqui (só nome, apresentação e
 * vocabulário) — o que volta no GET é exibível.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, falhaInterna, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  lerPersonalizacao,
  personalizacaoProspeccaoSchema,
} from "@/lib/prospecting/personalizar";
import { atualizarSettingDaOrganizacao } from "@/lib/organizations/atualizar-setting";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "prospecting_settings" });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", authz.org.orgId)
    .maybeSingle();
  if (error) return falhaInterna("internal_error", error, { requestId });

  return ok(
    { personalizacao: lerPersonalizacao((data as { settings?: unknown } | null)?.settings) },
    { requestId },
  );
}

export async function PATCH(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "prospecting_settings" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const parsed = personalizacaoProspeccaoSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Dados inválidos."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const admin = createAdminClient();
  // Só a chave `prospeccao`, pelo banco (D-132): regravar o `settings` inteiro apagaria,
  // numa escrita simultânea, a chave que outra tela acabou de salvar.
  const gravado = await atualizarSettingDaOrganizacao(admin, authz.org.orgId, ["prospeccao"], parsed.data);
  if (!gravado.ok) return falhaInterna("internal_error", gravado.detalhe ?? gravado.motivo, { requestId });

  void audit({
    action: "prospecting.settings_updated",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "organization",
    resourceId: authz.org.orgId,
    requestId,
    metadata: parsed.data as unknown as Record<string, unknown>,
  });

  return ok({ personalizacao: parsed.data }, { requestId });
}
