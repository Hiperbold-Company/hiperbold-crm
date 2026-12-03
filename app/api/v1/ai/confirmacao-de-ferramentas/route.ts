/**
 * GET /api/v1/ai/confirmacao-de-ferramentas — as ferramentas de escrita da tela IA › Ações
 * (Leva 4, migration 1049): quais agentes as usam e se pedem confirmação humana.
 *
 * Mesmo papel da tela (manager) e mesmo montador da página (`lerFerramentasDaTela`).
 * organization_id vem SEMPRE de requireRole.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { lerFerramentasDaTela } from "@/lib/ai/confirmacao/tela";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "ai_tools_confirmacao" });
  if (!authz.ok) return authz.response;
  const ferramentas = await lerFerramentasDaTela(createAdminClient(), authz.org.orgId, authz.org.timezone);
  return ok({ ferramentas }, { requestId });
}
