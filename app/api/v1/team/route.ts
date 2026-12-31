import type { InterfaceSettings } from "@/lib/navigation/interface";
/**
 * GET /api/v1/team — list members of the active organization.
 *
 * Strategy: prefer the service-role admin client to enrich each membership
 * row with `auth.users` data (email, full_name, last_sign_in_at). When service
 * role is not configured (dev placeholder), degrade gracefully and return
 * memberships with `email = null` — the UI can still render role/status.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { autorizarAdministracao } from "@/lib/api/auth-dual-admin";
import { ok, falhaInterna } from "@/lib/api/wrappers";
import { createAdminClient } from "@/lib/supabase/admin";
import { isServiceRoleConfigured } from "@/lib/audit";

export const dynamic = "force-dynamic";

interface MembershipRow {
  interface_settings?: InterfaceSettings;
  user_id: string;
  role: string;
  invited_at: string | null;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
  /** Vínculo da agência que opera o CRM (migration 0974). */
  membro_da_agencia: boolean;
  /** Pode ficar como responsável por atendimento (migration 1322). */
  recebe_atendimento: boolean;
}

interface MemberDto extends MembershipRow {
  email: string | null;
  full_name: string | null;
  last_sign_in_at: string | null;
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  // spec 13 §4: team read é manager+ (viewer/agent = none; nota 7). Sessão OU
  // token (`role:manager`+, `mcp:read`) — a org do token sai da linha dele.
  const authz = await autorizarAdministracao(req, {
    requestId,
    resource: "team",
    role: "manager",
    escrita: false,
  });
  if (!authz.ok) return authz.response;
  const activeOrg = { orgId: authz.organizationId };

  const supabase = authz.supabase;
  const { data: rows, error } = await supabase
    .from("user_organizations")
    .select("user_id, role, interface_settings, invited_at, accepted_at, revoked_at, created_at, membro_da_agencia, recebe_atendimento")
    .eq("organization_id", activeOrg.orgId)
    // Revogado CONTINUA na lista, com `revoked_at` preenchido — a tela o
    // distingue. Filtrá-lo aqui fazia a revogação sumir com a pessoa, e sem a
    // linha não há de onde reativar: a única volta era emitir convite novo, um
    // caminho longo e cheio de beco (medido em 2026-09-10, numa instalação
    // real, com alguém de verdade preso nele).
    //
    // Quem lê esta lista já é `manager` ou mais — a linha não conta a ninguém
    // nada que a pessoa não pudesse ver antes da revogação.
    .order("created_at", { ascending: true });

  if (error) return falhaInterna("internal_error", error, { requestId });

  const members: MembershipRow[] = (rows ?? []) as MembershipRow[];

  if (!isServiceRoleConfigured() || members.length === 0) {
    const degraded: MemberDto[] = members.map((m) => ({
      ...m,
      email: null,
      full_name: null,
      last_sign_in_at: null,
    }));
    return ok(degraded, { requestId });
  }

  const admin = createAdminClient();
  const enriched: MemberDto[] = await Promise.all(
    members.map(async (m) => {
      const { data: userRes } = await admin.auth.admin.getUserById(m.user_id);
      const u = userRes?.user;
      return {
        ...m,
        email: u?.email ?? null,
        full_name: (u?.user_metadata?.full_name as string | undefined) ?? null,
        last_sign_in_at: u?.last_sign_in_at ?? null,
      };
    }),
  );
  return ok(enriched, { requestId });
}
