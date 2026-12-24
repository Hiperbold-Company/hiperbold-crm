/**
 * POST /api/v1/webhooks/nuvemshop/customer-redact
 *
 * Receives Nuvemshop `customer/redact` LGPD webhook.
 * Flow (Spec 06 §5.6, CLAUDE.md LGPD rules L-01..L-06):
 *
 *  1. Read raw body (must not be re-stringified — needed for HMAC).
 *  2. Parse JSON and extract store_id.
 *  3. Resolve organization_id from tenant_integrations by store_id (NOT from body).
 *  4. Decrypt and verify HMAC SHA256 (timingSafeEqual).
 *  5. Idempotency: insert webhook_events_log; skip if duplicate (already ack'd).
 *  6. Resolve internal contact by Nuvemshop customer id (may be null — L-03).
 *  7. Insert lgpd_requests (due_at = now + 15 BR business days).
 *  8. Emit lgpd.redact_received on event_log for the async worker (S-08.05).
 *  9. Audit log (no raw PII — ids only).
 * 10. Return 200 within <5s.
 */

import type { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { lerCorpoDaRequisicao, TETO_DO_AVISO } from "@/lib/http/corpo-com-limite";
import { createAdminClient } from "@/lib/supabase/admin";
import { cabecalhosSemSegredo, hashDaAssinatura } from "@/lib/webhooks/arquivo-sem-segredo";
import { createLgpdRequest, findContactByExternalId } from "@/lib/lgpd/repository";
import {
  lojaEmMaisDeUmaEmpresa,
  recusarLojaEmMaisDeUmaEmpresa,
} from "@/lib/nuvemshop/loja-em-varias-empresas";
import {
  abrirCicloLgpd,
  fecharPonteiroLgpd,
  gravarPonteiroLgpd,
  type LinhaDoPonteiro,
} from "../ponteiro-lgpd";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface NuvemshopCustomerRedactPayload {
  store_id?: number | string;
  /** Optional event id for deduplication. */
  event_id?: string;
  /** Launch timestamp of the event, when the platform sends it. */
  event_launch_ts?: number | string;
  customer?: {
    id?: number | string;
    email?: string | null;
    phone?: string | null;
    [k: string]: unknown;
  };
  orders_requested?: Array<number | string>;
  [k: string]: unknown;
}

// ---------------------------------------------------------------------------
// HMAC verification (inline — wraps verifyHmac from oauth.ts for clarity)
// ---------------------------------------------------------------------------

function verifyHmacSha256(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !secret) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  let received: Buffer;
  try {
    received = Buffer.from(signatureHeader.trim(), "hex");
  } catch {
    return false;
  }
  if (received.length !== expected.length) return false;
  try {
    return timingSafeEqual(received, expected);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export async function POST(req: NextRequest): Promise<NextResponse> {
  // 1. Read raw body for HMAC
  const corpoLido = await lerCorpoDaRequisicao(req, TETO_DO_AVISO);
  if (!corpoLido.ok) {
    return fail("payload_too_large", "request body too large", 413);
  }
  const rawBody = corpoLido.texto;

  // 2. Parse JSON
  let body: NuvemshopCustomerRedactPayload;
  try {
    body = JSON.parse(rawBody) as NuvemshopCustomerRedactPayload;
  } catch {
    return fail("invalid_request", "invalid_json", 400);
  }

  const storeId = body.store_id !== undefined ? String(body.store_id) : "";
  if (!storeId) {
    return fail("invalid_request", "missing store_id", 400);
  }

  const admin = createAdminClient();

  // 3. Resolve organization from tenant_integrations
  //    organization_id is resolved from a trusted source (the store_id lookup on DB),
  //    never from the request body.
  const { data: integration, error: lookupErr } = await admin
    .from("tenant_integrations")
    .select("id, organization_id, webhook_secret_encrypted")
    .eq("provider", "nuvemshop")
    .eq("store_metadata->>store_id", storeId)
    .maybeSingle();

  if (lojaEmMaisDeUmaEmpresa(lookupErr)) {
    return recusarLojaEmMaisDeUmaEmpresa(
      rawBody,
      req.headers.get("x-linkedstore-hmac-sha256"),
      storeId,
      "customer/redact",
    );
  }
  if (lookupErr || !integration) {
    console.warn(`[lgpd-customer-redact] tenant not found for store_id=${storeId}`);
    // Intentional 404 — this is a LGPD endpoint; fail-open would be wrong.
    return fail("not_found", "integration_not_found", 404);
  }

  const orgId: string = integration.organization_id;

  // 4. Decrypt webhook secret and verify HMAC
  const dec = await admin.rpc("fn_decrypt_oauth", {
    ciphertext: integration.webhook_secret_encrypted,
  });

  if (dec.error || !dec.data) {
    console.error(`[lgpd-customer-redact] decrypt failed for org=${orgId}: ${dec.error?.message}`);
    await audit({
      action: "webhook.hmac_invalid",
      organizationId: orgId,
      metadata: { reason: "decrypt_failed", event: "customer/redact", store_id: storeId },
    });
    return fail("internal_error", "decrypt_failed", 500);
  }

  const clientSecret = dec.data as string;
  const sigHeader =
    req.headers.get("x-linkedstore-hmac-sha256") ??
    req.headers.get("X-Linkedstore-Hmac-Sha256");

  if (!verifyHmacSha256(rawBody, sigHeader, clientSecret)) {
    await audit({
      action: "webhook.hmac_invalid",
      organizationId: orgId,
      metadata: { event: "customer/redact", store_id: storeId },
    });
    console.warn(`[lgpd-customer-redact] HMAC invalid for org=${orgId} store_id=${storeId}`);
    return fail("unauthenticated", "invalid_signature", 401);
  }

  // 5. Idempotency — use webhook_events_log unique key (org, provider, event_type, external_id)
  const externalEventId =
    body.event_id ??
    (body.event_launch_ts != null
      ? `customer/redact:${storeId}:${String(body.customer?.id ?? "unknown")}:${String(body.event_launch_ts)}`
      // Stable fallback: hash of store_id + customer_id (no event_id in all Nuvemshop versions)
      : (() => {
      const raw = `customer/redact:${storeId}:${String(body.customer?.id ?? "unknown")}`;
      return createHmac("sha256", clientSecret).update(raw).digest("hex").slice(0, 32);
    })());

  // Sem credencial e com a assinatura em hash: o arquivo não serve de reenvio (D-249 item 5).
  const safeHeaders = cabecalhosSemSegredo(req.headers);

  const linha: LinhaDoPonteiro = {
    organization_id: orgId,
    provider: "nuvemshop",
    http_method: "POST",
    headers: safeHeaders,
    raw_body: rawBody,
    payload_parsed: body as unknown as Record<string, unknown>,
    signature_header: hashDaAssinatura(sigHeader),
    valid_signature: true,
    event_type: "customer/redact",
    external_id: externalEventId,
    status: "received",
    attempts: 0,
  };

  // A reentrega não vira pedido novo: o contrato (janela, graça, erro) está em ../ponteiro-lgpd.ts.
  const ciclo = await abrirCicloLgpd(admin, linha, await gravarPonteiroLgpd(admin, linha));
  if (ciclo.tipo === "idempotente") {
    return ok({ received: true, idempotent: true });
  }
  if (ciclo.tipo === "em_andamento") {
    // Outra entrega desta chave ainda pode falhar: 503 pede nova tentativa.
    return fail("unavailable", "lgpd_delivery_in_progress", 503);
  }

  const webhookLogId: string | null = ciclo.id;

  // 6. Resolve internal contact (L-03: null is valid if contact not in CRM)
  const customerId =
    body.customer?.id !== undefined ? String(body.customer.id) : null;
  const customerEmail =
    typeof body.customer?.email === "string" ? body.customer.email : null;

  let contactId: string | null = null;

  // 7. Insert lgpd_requests (SLA = 15 BR business days per L-04)
  const now = new Date();
  let requestId: string;
  let dueAt: string;

  try {
    // Dentro do `try`: a falha da busca também fecha o ponteiro, para a reentrega refazer.
    if (customerId) {
      const contact = await findContactByExternalId(orgId, customerId, customerEmail);
      contactId = contact?.id ?? null;
    }
    const result = await createLgpdRequest({
      organizationId: orgId,
      requestType: "redact",
      source: "nuvemshop",
      contactId,
      externalCustomerId: customerId,
      receivedAt: now,
      slaDays: 15,
      payload: {
        // Minimização: só o id na loja. O worker acha o contato por `contact_id` e
        // `external_customer_id`; e-mail e telefone servem só à busca acima, em memória.
        customer: customerId !== null ? { id: body.customer?.id } : null,
        store_id: storeId,
        orders_requested: body.orders_requested ?? [],
        webhook_log_id: webhookLogId,
        // Non-sensitive headers for traceability
        x_request_id: req.headers.get("x-request-id") ?? null,
      },
    });
    requestId = result.id;
    dueAt = result.due_at;
  } catch (err) {
    console.error(`[lgpd-customer-redact] createLgpdRequest failed: ${(err as Error).message}`);
    if (webhookLogId) {
      // Linha `error`: a próxima reentrega refaz em vez de receber um 200 falso.
      await fecharPonteiroLgpd(admin, orgId, webhookLogId, {
        ok: false,
        motivo: "lgpd_request_create_failed",
      });
    }
    return fail("internal_error", "lgpd_request_create_failed", 500);
  }

  // 8. Emit lgpd.redact_received on event_log for async worker (S-08.05)
  const { error: emitErr } = await admin.rpc("emit_event", {
    p_event_type: "lgpd.redact_received",
    p_entity_kind: "lgpd_request",
    p_entity_id: requestId,
    p_payload: {
      request_id: requestId,
      organization_id: orgId,
      scope: "contact",
      emergency: false,
      external_customer_id: customerId,
      contact_id: contactId,
    } as unknown as Record<string, unknown>,
    p_metadata: { store_id: storeId, due_at: dueAt },
    p_organization_id: orgId,
  });

  if (emitErr) {
    console.error(`[lgpd-customer-redact] emit_event failed: ${emitErr.message}`);
    // Não bloqueia: o cron `lgpd-sla-watcher` reemite o pedido que ficou em `received`.
  }

  // 9. Audit log — ids only, no raw PII
  await audit({
    action: "lgpd.redact_received",
    organizationId: orgId,
    resourceType: "lgpd_request",
    resourceId: requestId,
    metadata: {
      source: "nuvemshop",
      store_id: storeId,
      external_customer_id: customerId,
      contact_id: contactId,
      due_at: dueAt,
      webhook_log_id: webhookLogId,
    },
  });

  if (webhookLogId) {
    await fecharPonteiroLgpd(admin, orgId, webhookLogId, { ok: true });
  }

  // 10. Return 200 (Nuvemshop requires 200 within 5s or retries)
  return ok({ received: true, request_id: requestId });
}
