import { randomUUID } from "node:crypto";

import { ok, fail } from "@/lib/api/wrappers";
import { falhaDaEscritaDePlatformAdmin, requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const SEMANA_EM_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * GET /api/v1/admin/audit/resumo — o KPI "ações na semana" da Auditoria.
 *
 * Só a contagem (nunca linhas) de `api_audit_log` dos últimos 7 dias, de
 * todas as empresas. Só platform admin; o cliente de serviço só entra DEPOIS
 * da checagem.
 */
export async function GET(): Promise<Response> {
  const requestId = randomUUID();

  try {
    await requirePlatformAdmin();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const desde = new Date(Date.now() - SEMANA_EM_MS).toISOString();
  const { count, error } = await createAdminClient()
    .from("api_audit_log")
    .select("id", { count: "exact", head: true })
    .gte("created_at", desde);

  if (error) {
    return fail("internal_error", "Query failed", 500, { requestId, details: error.message });
  }

  return ok({ acoes_na_semana: count ?? 0, desde }, { requestId });
}
