/**
 * POST /api/v1/webhooks/nuvemshop/store-redact
 *
 * Receives Nuvemshop `store/redact` LGPD webhook — the "nuclear" webhook
 * emitted when a merchant uninstalls the app. Signals a full tenant redact
 * within 30 days (D+15 SLA per BR business days).
 *
 * Flow (Spec 06 §5.6, CLAUDE.md LGPD rules L-01..L-06):
 *
 *  1. Read raw body for HMAC verification.
 *  2. Parse JSON and extract store_id.
 *  3. Resolve organization_id from tenant_integrations (NOT from body).
 *  4. Decrypt and verify HMAC SHA256 (timingSafeEqual).
 *  5. Idempotency: insert webhook_events_log; skip if duplicate (23505).
 *  6. Count active (non-anonymized) contacts da loja (source='nuvemshop') → expected_contacts_count.
 *  7. Insert lgpd_requests (emergency=true, scope='tenant', SLA=15 BR biz days).
 *  8. Emit lgpd.redact_received with tenant-scope payload.
 *  9. Audit log (no PII — store_id + counts only).
 * 10. Return 200 within <5s.
 *
 * NOTE: organizations.status NUNCA muda, nem aqui nem no worker (D-140): apagar
 * os dados da loja é anonimizar os contatos de origem Nuvemshop, não apagar o
 * tenant. O CRM multicanal segue de pé com o que não veio da loja.
 */

import type { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { lerCorpoDaRequisicao, TETO_DO_AVISO } from "@/lib/http/corpo-com-limite";
import { createAdminClient } from "@/lib/supabase/admin";
import { cabecalhosSemSegredo, hashDaAssinatura } from "@/lib/webhooks/arquivo-sem-segredo";
import { LOJA_TROCOU_DE_EMPRESA } from "@/lib/lgpd/types";
import { createLgpdRequest } from "@/lib/lgpd/repository";
import {
  lojaEmMaisDeUmaEmpresa,
  lojaTrocouDeEmpresaRecentemente,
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

interface NuvemshopStoreRedactPayload {
  store_id?: number | string;
  store_name?: string | null;
  /** Optional event id for deduplication. */
  event_id?: string;
  /** Launch timestamp of the event, when the platform sends it. */
  event_launch_ts?: number | string;
  /** App version or identifier. */
  app_version?: string | null;
  [k: string]: unknown;
}

// ---------------------------------------------------------------------------
// HMAC verification (same pattern as Wave 1 customer-redact)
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
  let body: NuvemshopStoreRedactPayload;
  try {
    body = JSON.parse(rawBody) as NuvemshopStoreRedactPayload;
  } catch {
    return fail("invalid_request", "invalid_json", 400);
  }

  const storeId = body.store_id !== undefined ? String(body.store_id) : "";
  if (!storeId) {
    return fail("invalid_request", "missing store_id", 400);
  }

  const admin = createAdminClient();

  // 3. Resolve organization_id from trusted source (DB lookup by store_id),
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
      "store/redact",
    );
  }
  if (lookupErr || !integration) {
    console.warn(`[lgpd-store-redact] tenant not found for store_id=${storeId}`);
    return fail("not_found", "integration_not_found", 404);
  }

  const orgId: string = integration.organization_id;

  // 4. Decrypt webhook secret and verify HMAC
  const dec = await admin.rpc("fn_decrypt_oauth", {
    ciphertext: integration.webhook_secret_encrypted,
  });

  if (dec.error || !dec.data) {
    console.error(`[lgpd-store-redact] decrypt failed for org=${orgId}: ${dec.error?.message}`);
    await audit({
      action: "webhook.hmac_invalid",
      organizationId: orgId,
      metadata: { reason: "decrypt_failed", event: "store/redact", store_id: storeId },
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
      metadata: { event: "store/redact", store_id: storeId },
    });
    console.warn(`[lgpd-store-redact] HMAC invalid for org=${orgId} store_id=${storeId}`);
    return fail("unauthenticated", "invalid_signature", 401);
  }

  // 5. Idempotency — webhook_events_log unique (org, provider, event_type, external_id)
  const externalEventId =
    body.event_id ??
    (body.event_launch_ts != null
      ? `store/redact:${storeId}:${String(body.event_launch_ts)}`
      : (() => {
      const raw = `store/redact:${storeId}`;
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
    event_type: "store/redact",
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

  // 6. Count active (non-anonymized) contacts da loja (source='nuvemshop'): stored
  //    for audit and forwarded to the worker so it can validate cascade completeness.
  const { count: activeContactsCount, error: countErr } = await admin
    .from("contacts")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", orgId) // programmatic tenant filter — service role bypasses RLS
    .eq("source", "nuvemshop")
    .eq("is_anonymized", false);

  if (countErr) {
    console.warn(`[lgpd-store-redact] contacts count error for org=${orgId}: ${countErr.message}`);
  }

  const expectedContactsCount = activeContactsCount ?? 0;

  // TRAVA DA TROCA DE ORGANIZAÇÃO: o aviso só traz o número da loja, e a
  // reentrega da instalação anterior cairia em quem a tem agora. Nesse caso o
  // pedido fica em revisão, sem sinal para o worker, e a marca no payload impede a
  // aprovação (`lojaTrocouDeEmpresa`). Lida ANTES de criar o pedido, para ele nascer marcado.
  let emRevisao = false;
  try {
    emRevisao = await lojaTrocouDeEmpresaRecentemente(admin, storeId);
  } catch (err) {
    // Falha passageira não é troca de empresa: marcar barraria a aprovação para sempre.
    console.error(`[lgpd-store-redact] ${(err as Error).message}`);
    if (webhookLogId) {
      await fecharPonteiroLgpd(admin, orgId, webhookLogId, {
        ok: false,
        motivo: "store_release_lookup_failed",
      });
    }
    return fail("internal_error", "store_release_lookup_failed", 500);
  }

  // 7. Insert lgpd_requests (emergency=true, scope='tenant', SLA=15 BR biz days)
  const now = new Date();
  let requestId: string;
  let dueAt: string;

  try {
    const result = await createLgpdRequest({
      organizationId: orgId,
      requestType: "store_redact",
      source: "nuvemshop",
      contactId: null,
      externalCustomerId: null,
      receivedAt: now,
      slaDays: 15,
      emergency: true,
      scope: "tenant",
      payload: {
        store_id: storeId,
        store_name: body.store_name ?? null,
        expected_contacts_count: expectedContactsCount,
        app_version: body.app_version ?? null,
        webhook_log_id: webhookLogId,
        x_request_id: req.headers.get("x-request-id") ?? null,
        ...(emRevisao ? { motivo_da_revisao: LOJA_TROCOU_DE_EMPRESA } : {}),
      },
    });
    requestId = result.id;
    dueAt = result.due_at;
  } catch (err) {
    console.error(`[lgpd-store-redact] createLgpdRequest failed: ${(err as Error).message}`);
    if (webhookLogId) {
      // Linha `error`: a próxima reentrega refaz em vez de receber um 200 falso.
      await fecharPonteiroLgpd(admin, orgId, webhookLogId, {
        ok: false,
        motivo: "lgpd_request_create_failed",
      });
    }
    return fail("internal_error", "lgpd_request_create_failed", 500);
  }

  if (emRevisao) {
    const { error: revisaoErr } = await admin
      .from("lgpd_requests")
      .update({ status: "pending_review", error_message: LOJA_TROCOU_DE_EMPRESA })
      .eq("organization_id", orgId)
      .eq("id", requestId);
    if (revisaoErr) {
      console.error(`[lgpd-store-redact] pending_review failed: ${revisaoErr.message}`);
    }
  } else {
    // 8. Emit lgpd.redact_received for async worker (S-08.05)
    const { error: emitErr } = await admin.rpc("emit_event", {
      p_event_type: "lgpd.redact_received",
      p_entity_kind: "lgpd_request",
      p_entity_id: requestId,
      p_payload: {
        request_id: requestId,
        organization_id: orgId,
        scope: "tenant",
        emergency: true,
        expected_contacts_count: expectedContactsCount,
      } as unknown as Record<string, unknown>,
      p_metadata: { store_id: storeId, due_at: dueAt },
      p_organization_id: orgId,
    });

    if (emitErr) {
      console.error(`[lgpd-store-redact] emit_event failed: ${emitErr.message}`);
      // Não bloqueia: o cron `lgpd-sla-watcher` reemite o pedido que ficou em `received`.
    }
  }

  // 9. Audit log — no PII; store_id + counts only
  await audit({
    action: "lgpd.store_redact_received",
    organizationId: orgId,
    resourceType: "lgpd_request",
    resourceId: requestId,
    metadata: {
      source: "nuvemshop",
      store_id: storeId,
      expected_contacts_count: expectedContactsCount,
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
