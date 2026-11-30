import { type NextRequest } from "next/server";

import { ok } from "@/lib/api/wrappers";
import { carregarResumoDoPainel } from "@/lib/admin/resumo-do-painel";
import { falhaDaEscritaDePlatformAdmin, requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

// GET /api/v1/admin/dashboard/resumo
// Só contagens agregadas (incidentes abertos, conversas de hoje, empresas novas
// por semana). Exige super-admin; o cliente de serviço só entra DEPOIS da checagem.
export async function GET(_req: NextRequest) {
  try {
    await requirePlatformAdmin();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err);
  }

  return ok(await carregarResumoDoPainel(createAdminClient()));
}
