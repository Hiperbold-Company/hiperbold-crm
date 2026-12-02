/**
 * GET   /api/v1/settings/assinatura — a assinatura do emissor (#2066).
 * PATCH /api/v1/settings/assinatura — grava (manager+).
 *
 * A porta que faltava: sem ela, `organizations.settings.assinatura_mensagens`
 * só ligava por SQL. Mesma forma de `settings/campanhas`: merge NÃO destrutivo
 * do jsonb, preservando as demais chaves, e leitura que falhou PARA a gravação
 * (tratá-la como `{}` regravaria o settings inteiro só com esta chave).
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, falhaInterna, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { assinaturaEntradaSchema, configAssinatura } from "@/lib/messaging/assinatura";
import { atualizarSettingDaOrganizacao } from "@/lib/organizations/atualizar-setting";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

async function lerSettings(orgId: string) {
  const { data, error } = await createAdminClient()
    .from("organizations")
    .select("settings")
    .eq("id", orgId)
    .maybeSingle();
  if (error) return { error };
  return { settings: ((data as { settings?: Record<string, unknown> } | null)?.settings ?? {}) as Record<string, unknown> };
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "message_signature" });
  if (!authz.ok) return authz.response;

  const lido = await lerSettings(authz.org.orgId);
  if ("error" in lido) return falhaInterna("internal_error", lido.error ?? "", { requestId });
  const c = configAssinatura(lido.settings);
  return ok({ humanos: c.humanos, ia: c.ia, nome_ia: c.nomeIa, por_agente: c.porAgente }, { requestId });
}

export async function PATCH(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "message_signature" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const parsed = assinaturaEntradaSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Dados inválidos."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }
  const lido = await lerSettings(authz.org.orgId);
  if ("error" in lido) return falhaInterna("internal_error", lido.error ?? "", { requestId });
  // `por_agente` ausente (cliente anterior ao #3310) mantém o que está gravado.
  const nova = { ...parsed.data, por_agente: parsed.data.por_agente ?? configAssinatura(lido.settings).porAgente };

  // Cliente admin: a RLS de `organizations` só deixa platform admin escrever.
  // Só a chave `assinatura_mensagens`, pelo banco (D-132): o resto do `settings` não volta do Node.
  const gravado = await atualizarSettingDaOrganizacao(
    createAdminClient(),
    authz.org.orgId,
    ["assinatura_mensagens"],
    nova,
  );
  if (!gravado.ok) return falhaInterna("internal_error", gravado.detalhe ?? gravado.motivo, { requestId });

  void audit({
    action: "settings.message_signature_updated",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "organization",
    resourceId: authz.org.orgId,
    requestId,
    metadata: nova,
  });

  return ok(nova, { requestId });
}
