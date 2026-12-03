import { NextRequest } from "next/server";

import { GET as saudeDoSistema } from "@/app/api/v1/health/route";
import { fail, ok } from "@/lib/api/wrappers";
import { falhaDaEscritaDePlatformAdmin, requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { estadoDoComponente, type ChecksDaSaude, type EstadoDoSistema } from "@/lib/admin/estado-do-sistema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/v1/admin/sistema/estado
// Reusa o que /api/v1/health já calcula (a MESMA função, sem ida à rede) e
// devolve só o estado de cada componente e a latência. Sem URL, sem motivo, sem
// texto de erro: o /health público já redige o endereço, e aqui nem o `error`
// que sobra dele sai. Exige super-admin.
export async function GET(_req: NextRequest) {
  try {
    await requirePlatformAdmin();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err);
  }

  let checks: ChecksDaSaude;
  try {
    // Sem `?verbose` e sem segredo: é o corpo público, o mesmo que um monitor vê.
    const res = await saudeDoSistema(new NextRequest("http://interno.local/api/v1/health"));
    const corpo = (await res.json()) as { data?: { checks?: ChecksDaSaude } };
    if (!corpo.data?.checks) throw new Error("sem_checks");
    checks = corpo.data.checks;
  } catch {
    return fail("health_unavailable", "Não foi possível ler o estado dos componentes.", 503);
  }

  const estado: EstadoDoSistema = estadoDoComponente(checks);
  return ok(estado);
}
