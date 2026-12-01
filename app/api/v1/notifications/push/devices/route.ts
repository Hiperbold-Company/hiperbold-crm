/**
 * GET /api/v1/notifications/push/devices — os aparelhos da PRÓPRIA pessoa com
 * aviso ligado nesta organização (App no celular › Aparelhos conectados).
 *
 * Nunca devolve `p256dh` nem `auth`: são as chaves de cifra do push. O
 * `endpoint` é devolvido só para o aparelho se reconhecer e para o DELETE
 * existente (que remove só a linha da própria pessoa).
 */
import { randomUUID } from "node:crypto";

import { ok, falhaInterna } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "push_subscriptions" });
  if (!authz.ok) return authz.response;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("push_subscriptions")
    .select("id, endpoint, user_agent, created_at, updated_at")
    .eq("organization_id", authz.org.orgId)
    .eq("user_id", authz.user.id)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) {
    // Tabela ausente num banco antigo: lista vazia, não 500 (a tela principal segue de pé).
    if (error.code === "PGRST205") return ok({ aparelhos: [] }, { requestId });
    return falhaInterna("internal_error", error, { requestId });
  }

  const aparelhos = (data ?? []).map((l) => ({
    id: l.id,
    endpoint: l.endpoint,
    user_agent: l.user_agent ?? null,
    connected_at: l.created_at,
    last_used_at: l.updated_at,
  }));
  return ok({ aparelhos }, { requestId });
}
