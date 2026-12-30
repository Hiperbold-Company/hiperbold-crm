/**
 * GET /api/v1/team/assignable — destinos válidos de transferência de conversa
 * (G3-01, ReassignDialog): membros ativos agent+ da org ativa.
 *
 * Exceção deliberada e MÍNIMA à matriz spec 13 §4 (team read = manager+): um
 * agent precisa escolher o destino pra transferir (decisão G1-06d). Exposto o
 * mínimo — user_id, nome e role. Sem e-mail, sem last_sign_in (LGPD/PII).
 *
 * Sessão OU chave `dsk_…` com `mcp:read` e papel agent+ (só leitura; org da linha
 * do token, filtrada à mão: o client do token é service role).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { autorizarAdministracao } from "@/lib/api/auth-dual-admin";
import { ok, falhaInterna } from "@/lib/api/wrappers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isServiceRoleConfigured } from "@/lib/audit";

export const dynamic = "force-dynamic";

interface AssignableMember {
  user_id: string;
  role: string;
  full_name: string | null;
  /** `false`: aparece em filtro e em nome de dono antigo, mas não é opção de responsável (migration 1322). */
  recebe_atendimento: boolean;
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  // Sessão OU token (`agent`+ e `mcp:read`). Membro da equipe não tem dono por atendente: sem `comDono`.
  const authz = await autorizarAdministracao(req, {
    requestId,
    resource: "team",
    role: "agent",
    escrita: false,
    // Uma chamada ao serviço de autenticação por membro.
    leituraCara: true,
  });
  if (!authz.ok) return authz.response;
  const orgId = authz.organizationId; // fonte confiável (cookie validado ou linha do token)

  // A RLS de user_organizations só mostra o próprio membership a um agent —
  // admin client filtrado manualmente pela org resolvida acima (doutrina:
  // service role + filtro explícito de organization_id de fonte confiável).
  const client =
    authz.via === "token" ? authz.supabase : isServiceRoleConfigured() ? createAdminClient() : await createClient();
  const { data: rows, error } = await client
    .from("user_organizations")
    .select("user_id, role, recebe_atendimento")
    .eq("organization_id", orgId)
    .is("revoked_at", null)
    .neq("role", "viewer")
    .order("created_at", { ascending: true });

  if (error) return falhaInterna("internal_error", error, { requestId });

  const memberships = (rows ?? []) as Array<{ user_id: string; role: string; recebe_atendimento: boolean }>;

  if (!isServiceRoleConfigured() || memberships.length === 0) {
    const degraded: AssignableMember[] = memberships.map((m) => ({ ...m, full_name: null }));
    return ok(degraded, { requestId });
  }

  const admin = createAdminClient();
  const members: AssignableMember[] = await Promise.all(
    memberships.map(async (m) => {
      const { data: userRes } = await admin.auth.admin.getUserById(m.user_id);
      return {
        ...m,
        full_name: (userRes?.user?.user_metadata?.full_name as string | undefined) ?? null,
      };
    }),
  );
  return ok(members, { requestId });
}
