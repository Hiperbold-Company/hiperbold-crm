/**
 * /api/v1/team/[user_id]/recebe-atendimento — a pessoa fica como responsável por atendimento? (migration 1322)
 *
 * GET devolve o que muda ao DESLIGAR (o que está aberto no nome dela, se é a última que atende, os números que
 * ficam sem ninguém); PATCH grava. Gerente em diante, como a disponibilidade, e vale também para o membro da
 * agência: a marca não mexe em papel nem em acesso.
 *
 * Nada é apagado nem transferido ao desligar: setor, responsáveis de canal e jornada ficam gravados e são
 * ignorados enquanto a marca estiver desligada.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, falhaInterna, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { invalidarUsuario } from "@/lib/auth/cache-curto";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { impactoDeDesligar } from "@/lib/team/impacto-recebe-atendimento";

export const dynamic = "force-dynamic";

type Contexto = { params: Promise<{ user_id: string }> };

const corpoSchema = z.object({ recebe_atendimento: z.boolean() }).strict();

export async function GET(_req: NextRequest, ctx: Contexto): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "team" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user_id: userId } = await ctx.params;
  if (!z.uuid().safeParse(userId).success) {
    return fail("not_found", t("Membro ativo não encontrado."), 404, { requestId });
  }
  try {
    const impacto = await impactoDeDesligar(createAdminClient(), authz.org.orgId, userId);
    if (!impacto) return fail("not_found", t("Membro ativo não encontrado."), 404, { requestId });
    return ok(impacto, { requestId });
  } catch (erro) {
    return falhaInterna("internal_error", erro, { requestId });
  }
}

export async function PATCH(req: NextRequest, ctx: Contexto): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "team" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user_id: userId } = await ctx.params;
  if (!z.uuid().safeParse(userId).success) {
    return fail("not_found", t("Membro ativo não encontrado."), 404, { requestId });
  }
  const corpo = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) {
    return fail("validation_failed", t("Diga se a pessoa recebe atendimento."), 422, { requestId });
  }

  // Cliente de servidor: a sessão não grava a marca (gatilho da 1322), e o vínculo de colega não é visível a um
  // gerente pela RLS. A organização vem da sessão.
  const admin = createAdminClient();
  invalidarUsuario(userId);
  const { data, error } = await admin
    .from("user_organizations")
    .update({ recebe_atendimento: corpo.data.recebe_atendimento })
    .eq("organization_id", authz.org.orgId)
    .eq("user_id", userId)
    .is("revoked_at", null)
    .select("id, user_id, recebe_atendimento")
    .maybeSingle();
  invalidarUsuario(userId);
  if (error) return falhaInterna("internal_error", error, { requestId });
  if (!data) return fail("not_found", t("Membro ativo não encontrado."), 404, { requestId });

  void audit({
    action: "team.recebe_atendimento_changed",
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    resourceType: "membership",
    resourceId: data.id,
    requestId,
    metadata: { target_user_id: userId, recebe_atendimento: corpo.data.recebe_atendimento },
  });

  return ok({ user_id: data.user_id, recebe_atendimento: data.recebe_atendimento }, { requestId });
}
