/**
 * GET /api/v1/billing/stripe/estado: o estado da assinatura da organização da
 * sessão, para a consulta curta da tela na volta do Checkout. O webhook é a
 * fonte da verdade; esta rota só lê o contrato.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { estadoStripeDoContrato } from "@/lib/billing/stripe/db-supabase";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const requestId = request.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "billing_contracts" });
  if (!authz.ok) return authz.response;
  try {
    const c = await estadoStripeDoContrato(createAdminClient(), authz.org.orgId);
    const ativaPelaStripe =
      !!c && c.gateway === "stripe" && c.status === "ativa" && c.stripeSubscriptionId !== null && c.stripeEncerradaEm === null;
    return ok(
      {
        status: c?.status ?? null,
        gateway: c?.gateway ?? null,
        plan_code: c?.planCode ?? null,
        current_period_end: c?.currentPeriodEnd ?? null,
        cancel_at_period_end: c?.cancelAtPeriodEnd ?? false,
        ativa_pela_stripe: ativaPelaStripe,
      },
      { requestId, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    logger.error("stripe_planos_estado_falhou", { requestId, erro: (err instanceof Error ? err.message : "").slice(0, 120) });
    return fail("internal_error", "Não foi possível ler a assinatura agora.", 500, { requestId });
  }
}
