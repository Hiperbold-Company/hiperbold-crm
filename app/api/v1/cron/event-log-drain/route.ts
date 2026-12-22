/**
 * GET/POST /api/v1/cron/event-log-drain
 *
 * Cron entry point for the generic event_log drain (Task 2, spec
 * webhooks/automação 2026-07-17), scheduled by the `scheduler` service
 * (`docker/scheduler/entrypoint.sh`). Each tick drains up to 50 `pending` rows
 * whose `event_type` has a handler registered via `ensureHandlersRegistered()`
 * — types drained by a dedicated cron (e.g. `ai_agent.dispatch_requested` →
 * agent-dispatcher) have no handler here and are left untouched.
 *
 * Auth: header `Authorization: Bearer <INTERNAL_CRON_SECRET>` (preferred) or
 * `<INTERNAL_SECRET>` (fallback), same pattern as agent-dispatcher. The
 * X-Cron-Secret header is also accepted as alias.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { drainEventLog } from "@/lib/event-log/drain";
import { ensureHandlersRegistered } from "@/lib/event-log/register-handlers";
import { logger } from "@/lib/logger";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { registrarBatimentoDoScheduler } from "@/lib/system/batimento-app";

export const dynamic = "force-dynamic";

/** De quantos em quantos minutos se procura compra da Meta sem resposta fora do prazo de repetir (1311). */
const MINUTOS_DA_VARREDURA = 15;

/**
 * O envio incerto cuja repetição foi recusada, ou parou sem conexão, não tem mais pedido na fila: sem isto,
 * o que falta do negócio nunca sairia. Vem antes do drain, que já leva o que ela enfileirar.
 */
async function encerrarComprasSemResposta(requestId: string): Promise<void> {
  if (new Date().getMinutes() % MINUTOS_DA_VARREDURA !== 0) return;
  try {
    const { data, error } = await createAdminClient().rpc("fn_varrer_compras_meta_sem_resposta");
    if (error) throw new Error(error.message);
    if (Number(data) > 0)
      void audit({
        action: "ad_conversion.unconfirmed_closed_run",
        organizationId: null,
        bypassedRls: true,
        metadata: { negocios: Number(data) },
        requestId,
      });
  } catch (err) {
    // A fila inteira não para por causa desta varredura: a próxima rodada tenta de novo.
    logger.error("[event-log-drain.cron] varredura de compras sem resposta falhou", {
      error: err instanceof Error ? err.message : String(err),
      requestId,
    });
  }
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  // Batimento do scheduler (migration 0961): esta rota roda a cada minuto pelo crond. Só depois da
  // autorização, e sem esperar: monitor não pode atrasar nem derrubar o drain.
  registrarBatimentoDoScheduler();

  ensureHandlersRegistered();
  await encerrarComprasSemResposta(requestId);
  try {
    const summary = await drainEventLog(createAdminClient());
    return ok(summary, { requestId });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    logger.error("[event-log-drain.cron] threw", { error: detail, requestId });
    return fail("internal_error", detail, 500, { requestId });
  }
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
