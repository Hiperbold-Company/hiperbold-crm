/**
 * Quem pode ser "atendente" de um item de comanda: a mesma regra de
 * `GET /api/v1/team/assignable` — membro ATIVO (sem `revoked_at`) da empresa da
 * sessão, de papel agent ou acima.
 *
 * ⚠️ O cliente é o ADMIN: a RLS de `user_organizations` só mostra o próprio
 * vínculo a um agent. O filtro de `organization_id` é explícito e vem da
 * sessão, nunca do corpo. Sem esta checagem, qualquer uuid entrava como
 * atendente e a comissão (e o nome no relatório) ia para alguém de fora.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export async function ehMembroAtivoDaEmpresa(
  admin: SupabaseClient,
  organizationId: string,
  userId: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", organizationId)
    .eq("user_id", userId)
    .is("revoked_at", null)
    .neq("role", "viewer")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return !!data;
}

/**
 * Dos `ids`, os que têm vínculo com a empresa — inclusive os REVOGADOS, para o
 * relatório continuar chamando pelo nome quem já saiu. Quem nunca foi da
 * empresa não entra: o nome dele não é da empresa para ler.
 */
export async function idsComVinculoComAEmpresa(
  admin: SupabaseClient,
  organizationId: string,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { data, error } = await admin
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", organizationId)
    .in("user_id", [...ids]);
  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((l: { user_id: string }) => l.user_id));
}
