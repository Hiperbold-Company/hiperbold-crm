/**
 * GET /api/v1/reports/financeiro/previsto — o "Previsto" do Faturamento.
 *
 * Negócios abertos × chance de ganho da etapa, por moeda. A regra mora em
 * `lib/faturamento/previsto.ts` (que reusa `lib/leads/previsao.ts`); aqui só há
 * transporte. O papel é o da tela de Faturamento (`viewer`), e o cliente é o de
 * SESSÃO: a RLS decide quais negócios cada pessoa enxerga. A organização sai da
 * sessão, nunca da query nem do corpo — esta rota nem lê parâmetros.
 */
import { randomUUID } from "node:crypto";

import { falhaInterna, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { carregarPrevistoDaOrganizacao } from "@/lib/faturamento/previsto";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "reports" });
  if (!authz.ok) return authz.response;

  try {
    const supabase = await createClient();
    const previsto = await carregarPrevistoDaOrganizacao(supabase, authz.org.orgId);
    return ok(previsto, { requestId });
  } catch (e) {
    return falhaInterna("internal_error", e, { requestId });
  }
}
