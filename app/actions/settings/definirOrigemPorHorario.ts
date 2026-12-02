"use server";

/**
 * Liga e desliga "Deduzir a origem do site pelo horário do clique" (doc de
 * decisão 259, PR #3906). O que a chave decide e por que vem desligada está em
 * `lib/leads/origem-por-horario.ts`.
 *
 * ⚠️ SERVICE ROLE COM `organization_id` DE FONTE CONFIÁVEL, como
 * `definirVendaPeloCanal`: o id vem de `resolveActiveOrg`, nunca de argumento.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { supportWriteError } from "@/lib/impersonate/support";
import { atualizarSettingDaOrganizacao } from "@/lib/organizations/atualizar-setting";
import { createAdminClient } from "@/lib/supabase/admin";

export type ResultadoOrigemPorHorario =
  | { ok: true }
  | {
      ok: false;
      error: "validation_failed" | "unauthenticated" | "forbidden_tenant" | "forbidden_role" | "mfa_required" | "erro_ao_gravar";
    };

export async function definirOrigemPorHorario(ligar: boolean): Promise<ResultadoOrigemPorHorario> {
  // Server Action é endpoint público: o tipo do parâmetro não chega ao servidor.
  const entrada = z.boolean().safeParse(ligar);
  if (!entrada.success) return { ok: false, error: "validation_failed" };

  const user = await loadAuthUser();
  if (!user) return { ok: false, error: "unauthenticated" };
  if (supportWriteError(user.support)) return { ok: false, error: "forbidden_role" };
  const org = await resolveActiveOrg(user);
  if (!org) return { ok: false, error: "forbidden_tenant" };
  if (!podeAdministrarEmpresa(user, org)) return { ok: false, error: "forbidden_role" };
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  const admin = createAdminClient();
  // `settings` é jsonb compartilhado: só a folha `conversions.site_origin_by_click_time` é
  // gravada, pelo banco (D-132), e o que não é nosso nunca volta do Node.
  const gravado = await atualizarSettingDaOrganizacao(
    admin,
    org.orgId,
    ["conversions", "site_origin_by_click_time"],
    entrada.data,
  );
  if (!gravado.ok) return { ok: false, error: "erro_ao_gravar" };

  await audit({
    action: "conversions.site_origin_by_click_time_updated",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "organization",
    resourceId: org.orgId,
    metadata: { ligado: entrada.data },
  });

  revalidatePath("/app/settings/conversoes");
  return { ok: true };
}
