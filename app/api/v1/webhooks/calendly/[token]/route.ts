/**
 * POST /api/v1/webhooks/calendly/[token] — os avisos do Calendly de UMA empresa.
 *
 * A organização sai SÓ do token do caminho (`tenant_integrations.webhook_path_token`
 * com `provider = 'calendly'`), nunca do corpo. Depois:
 *   1. integração que não está `healthy` → 404 genérico (o Calendly para de insistir
 *      numa assinatura que alguém desconectou);
 *   2. assinatura conferida com a chave cifrada da integração → 401 sem detalhe;
 *   3. recurso desligado na empresa → 200 ignorado (o aviso é aceito e nada muda);
 *   4. `processarAvisoDoCalendly`, que é idempotente.
 *
 * Falha interna de processamento devolve 500 para o Calendly reenviar: a
 * reentrega bate no dedupe e não duplica nada.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { CABECALHO_DA_ASSINATURA, conferirAssinaturaDoCalendly } from "@/lib/calendly/assinatura";
import { calendlyLigadoNaEmpresa, lerConfiguracaoDoCalendly, PROVEDOR_CALENDLY } from "@/lib/calendly/configuracao";
import { lerAvisoDoCalendly } from "@/lib/calendly/payload";
import { processarAvisoDoCalendly } from "@/lib/calendly/processar";
import { lerCorpoDaRequisicao } from "@/lib/http/corpo-com-limite";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TETO_CORPO_BYTES = 256 * 1024;
const LIMITE_POR_MINUTO = 120;

interface RouteCtx {
  params: Promise<{ token: string }>;
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<NextResponse> {
  const requestId = randomUUID();
  const { token } = await ctx.params;
  if (!token || !/^[0-9a-f]{16,128}$/i.test(token)) return fail("not_found", "Not found.", 404, { requestId });

  const rl = await checkRateLimit(`webhook_calendly:${token}`, LIMITE_POR_MINUTO, 60);
  if (!rl.allowed) {
    return fail("rate_limited", "Too many requests.", 429, { requestId, headers: { "Retry-After": "60" } });
  }

  const corpo = await lerCorpoDaRequisicao(req, TETO_CORPO_BYTES);
  if (!corpo.ok) return fail("payload_too_large", "Request body too large.", 413, { requestId });

  const admin = createAdminClient();
  const { data: integracao, error } = await admin
    .from("tenant_integrations")
    .select("id, organization_id, status, store_metadata, webhook_secret_encrypted")
    .eq("provider", PROVEDOR_CALENDLY)
    .eq("webhook_path_token", token)
    .maybeSingle();
  if (error) return fail("internal_error", "Internal error.", 500, { requestId });
  if (!integracao || integracao.status !== "healthy") return fail("not_found", "Not found.", 404, { requestId });
  const org = integracao.organization_id as string;

  let chave: string | null = null;
  try {
    if (integracao.webhook_secret_encrypted) {
      chave = await decryptWebhookSecret(admin, String(integracao.webhook_secret_encrypted), {
        lancarSePassageira: true,
      });
    }
  } catch {
    // O banco oscilou: 5xx pede a reentrega. O 401 diria "assinatura errada" e perderia o aviso.
    return fail("internal_error", "Internal error.", 500, { requestId });
  }
  const assinatura = conferirAssinaturaDoCalendly({
    corpo: corpo.texto,
    cabecalho: req.headers.get(CABECALHO_DA_ASSINATURA),
    chave,
  });
  if (!assinatura.ok) {
    void audit({
      action: "calendly.webhook_invalid_signature",
      organizationId: org,
      requestId,
      metadata: { motivo: assinatura.motivo },
    });
    return fail("unauthenticated", "Invalid signature.", 401, { requestId });
  }

  const { data: organizacao, error: erroDaEmpresa } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", org)
    .maybeSingle();
  if (erroDaEmpresa) return fail("internal_error", "Internal error.", 500, { requestId });
  if (!calendlyLigadoNaEmpresa((organizacao as { settings?: unknown } | null)?.settings)) {
    return ok({ accepted: false, reason: "recurso_desligado" }, { requestId });
  }
  const config = lerConfiguracaoDoCalendly(integracao.store_metadata);
  if (!config) return ok({ accepted: false, reason: "sem_configuracao" }, { requestId });

  let json: unknown;
  try {
    json = JSON.parse(corpo.texto);
  } catch {
    return fail("invalid_request", "Invalid JSON.", 400, { requestId });
  }
  const aviso = lerAvisoDoCalendly(json);
  if (aviso.tipo === "ignorado") return ok({ accepted: false, reason: aviso.motivo }, { requestId });
  if (aviso.tipo === "invalido") return fail("invalid_request", "Invalid payload.", 400, { requestId });

  try {
    const r = await processarAvisoDoCalendly(
      admin,
      { organizationId: org, config, requestId },
      aviso.evento,
      aviso.convidado,
    );
    return ok({ accepted: true, acao: r.acao }, { requestId });
  } catch (err) {
    logger.error("[calendly.webhook] processamento falhou", {
      organization_id: org,
      request_id: requestId,
      error: err instanceof Error ? err.message : String(err),
    });
    return fail("internal_error", "Internal error.", 500, { requestId });
  }
}
