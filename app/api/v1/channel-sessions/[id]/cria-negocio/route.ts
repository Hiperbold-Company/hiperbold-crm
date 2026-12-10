import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

const toggleSchema = z.object({ cria_negocio: z.boolean() }).strict();

/** Lê se conversa nova por esta conexão cria negócio no funil. */
export async function GET(_req: NextRequest, { params }: Context): Promise<Response> {
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: "leitura" });
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", "Conexão inválida.", 422, { requestId });
  const { data, error } = await createAdminClient().from("channel_sessions")
    .select("cria_negocio").eq("organization_id", auth.org.orgId).eq("id", id)
    .is("archived_at", null).maybeSingle();
  if (error) return fail("internal_error", "Não foi possível carregar a configuração da conexão.", 500, { requestId });
  if (!data) return fail("not_found", "Conexão não encontrada.", 404, { requestId });
  return ok({ cria_negocio: data.cria_negocio !== false }, { requestId });
}

/** Só administradores mudam a chave. */
export async function PATCH(req: NextRequest, { params }: Context): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: true });
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", "Conexão inválida.", 422, { requestId });
  const parsed = toggleSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", "Informe cria_negocio como verdadeiro ou falso.", 422, { requestId });
  const { data, error } = await createAdminClient().from("channel_sessions")
    .update({ cria_negocio: parsed.data.cria_negocio })
    .eq("organization_id", auth.org.orgId).eq("id", id)
    .is("archived_at", null).select("id");
  if (error) return fail("internal_error", "Não foi possível salvar a configuração da conexão. Verifique se o banco está atualizado.", 500, { requestId });
  if (!data || data.length === 0) return fail("not_found", "Conexão não encontrada.", 404, { requestId });
  void audit({
    action: "channel.lead_creation_changed", actorUserId: auth.user.id,
    organizationId: auth.org.orgId, resourceType: "channel_session", resourceId: id, requestId,
    metadata: { cria_negocio: parsed.data.cria_negocio },
  });
  return ok(parsed.data, { requestId });
}
