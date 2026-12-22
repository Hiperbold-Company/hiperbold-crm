import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET  — chave VAPID pública (ou enabled=false se o operador não configurou) e a
 *        opção da empresa para a tela bloqueada, que a bandeja do app aberto aplica.
 * PUT  — grava a inscrição deste navegador.
 * PATCH — o navegador trocou a inscrição (`pushsubscriptionchange`, no service
 *        worker): grava a nova na MESMA empresa da antiga e apaga a antiga.
 * DELETE — remove a inscrição pelo endpoint.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail, falhaInterna } from "@/lib/api/wrappers";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { lerTelaBloqueada } from "@/lib/notifications/tela-bloqueada";
import { vapidPronto, vapidPublica } from "@/lib/notifications/vapid";
import { endpointDePushPermitido } from "@/lib/notifications/endpoint-de-push";
import { traduzir } from "@/lib/i18n/dicionario";
import { truncarUserAgent } from "@/lib/notifications/rotulo-do-aparelho";

export const dynamic = "force-dynamic";

// O servidor faz POST para este endereço a cada mensagem (D-097): só https nos
// serviços de push dos navegadores, não qualquer URL.
const endpointSchema = z
  .string()
  .url()
  .refine(endpointDePushPermitido, "endpoint fora dos serviços de push conhecidos");

const subSchema = z.object({
  endpoint: endpointSchema,
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
});

/** O corpo da renovação cabe folgado em 8 KB. */
const TETO_DA_RENOVACAO_BYTES = 8 * 1024;

const renovacaoSchema = z.object({
  endpoint: z
    .string()
    .url()
    .max(2048)
    .refine(endpointDePushPermitido, "endpoint fora dos serviços de push conhecidos"),
  keys: z.object({ p256dh: z.string().min(1).max(128), auth: z.string().min(1).max(64) }),
  // Só serve para achar a linha do PRÓPRIO usuário: nada é enviado a ele.
  endpoint_antigo: z.string().url().max(2048).optional(),
});

/** Corpo recusado, igual no PUT e no PATCH. */
function recusaDoCorpo(erro: z.ZodError, t: (texto: string) => string, requestId: string): Response {
  // Recusa própria: a frase do `refine` morria em `details`, e a tela só
  // mostrava "Campos inválidos.".
  if (erro.issues.some((i) => i.path[0] === "endpoint" && i.code === "custom")) {
    return fail(
      "push_service_unsupported",
      t(
        "O serviço de push deste navegador não está entre os que esta instalação entrega — atualize o navegador e refaça a inscrição.",
      ),
      422,
      { requestId, details: erro.flatten() },
    );
  }
  return fail("validation_failed", t("Campos inválidos."), 422, { requestId, details: erro.flatten() });
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "push_subscriptions" });
  if (!authz.ok) return authz.response;
  const { modo } = await lerTelaBloqueada(createAdminClient(), authz.org.orgId);
  return ok({ enabled: vapidPronto(), public_key: vapidPublica(), conteudo: modo }, { requestId });
}

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "push_subscriptions" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  if (!vapidPronto()) {
    return fail("unavailable", t("Web Push não configurado nesta instalação."), 503, { requestId });
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }
  const parsed = subSchema.safeParse(raw);
  if (!parsed.success) return recusaDoCorpo(parsed.error, t, requestId);

  const { user, org } = authz;
  const supabase = await createClient();
  const { error } = await supabase.from("push_subscriptions" as never).upsert(
    {
      organization_id: org.orgId,
      user_id: user.id,
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      user_agent: truncarUserAgent(req.headers.get("user-agent")),
      updated_at: new Date().toISOString(),
    } as never,
    { onConflict: "endpoint" },
  );

  if (error) {
    if (error.code === "PGRST205") {
      return fail("unavailable", t("Web Push ainda não está no banco desta instalação."), 503, { requestId });
    }
    return falhaInterna("internal_error", error, { requestId });
  }

  void audit({
    action: "notification_prefs.changed",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "push_subscription",
    requestId,
    metadata: { channel: "web_push" },
  });

  return ok({ ok: true }, { requestId });
}

export async function PATCH(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "push_subscriptions" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  if (!vapidPronto()) {
    return fail("unavailable", t("Web Push não configurado nesta instalação."), 503, { requestId });
  }

  const lido = await lerCorpoComTeto(req, TETO_DA_RENOVACAO_BYTES, { requestId, idioma: authz.user.idioma });
  if (!lido.ok) return lido.response;
  let raw: unknown;
  try {
    raw = await lido.corpo.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }
  const parsed = renovacaoSchema.safeParse(raw);
  if (!parsed.success) return recusaDoCorpo(parsed.error, t, requestId);

  const { user, org } = authz;
  const { endpoint, keys } = parsed.data;
  const antigo = parsed.data.endpoint_antigo === endpoint ? undefined : parsed.data.endpoint_antigo;
  const supabase = await createClient();

  // A empresa é a que o aparelho JÁ avisava, não a que está aberta agora: quem é
  // de duas empresas teria os avisos trocados de empresa por uma renovação que
  // ela nem viu acontecer. O filtro por `user_id` impede herdar de inscrição alheia.
  let organizationId = org.orgId;
  for (const alvo of antigo ? [antigo, endpoint] : [endpoint]) {
    const { data, error } = await supabase
      .from("push_subscriptions" as never)
      .select("organization_id")
      .eq("user_id" as never, user.id)
      .eq("endpoint" as never, alvo)
      .maybeSingle();
    if (error) return falhaInterna("internal_error", error, { requestId });
    const linha = data as { organization_id: string } | null;
    if (linha) {
      organizationId = linha.organization_id;
      break;
    }
  }

  const { error } = await supabase.from("push_subscriptions" as never).upsert(
    {
      organization_id: organizationId,
      user_id: user.id,
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      user_agent: truncarUserAgent(req.headers.get("user-agent")),
      updated_at: new Date().toISOString(),
    } as never,
    { onConflict: "endpoint" },
  );
  if (error) return falhaInterna("internal_error", error, { requestId });

  if (antigo) {
    // A nova já está gravada: se a antiga sobrar, sai no primeiro envio que o
    // serviço de push recusar (404/410). Não derruba a renovação.
    const { error: erroAoApagar } = await supabase
      .from("push_subscriptions" as never)
      .delete()
      .eq("endpoint" as never, antigo)
      .eq("user_id" as never, user.id);
    if (erroAoApagar) {
      logger.warn("notifications.push: não apagou a inscrição antiga", {
        request_id: requestId,
        erro: erroAoApagar.message,
      });
    }
  }

  void audit({
    action: "notification_prefs.changed",
    actorUserId: user.id,
    organizationId,
    resourceType: "push_subscription",
    requestId,
    // Nunca o endpoint nem as chaves: são credenciais de entrega.
    metadata: { channel: "web_push", motivo: "renovacao" },
  });

  return ok({ ok: true }, { requestId });
}

export async function DELETE(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "push_subscriptions" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }
  const parsed = z.object({ endpoint: z.string().url() }).safeParse(raw);
  if (!parsed.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, { requestId });
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("push_subscriptions" as never)
    .delete()
    .eq("endpoint" as never, parsed.data.endpoint)
    .eq("user_id" as never, authz.user.id)
    .select("organization_id");

  if (error) return falhaInterna("internal_error", error, { requestId });
  // Sem linha removida não houve mutação, e não há o que auditar.
  const removida = (data as Array<{ organization_id: string }> | null)?.[0];
  if (removida) {
    void audit({
      action: "notification_prefs.push_subscription_removed",
      actorUserId: authz.user.id,
      organizationId: removida.organization_id,
      resourceType: "push_subscription",
      requestId,
      metadata: { channel: "web_push", escopo: "aparelho" },
    });
  }
  return ok({ ok: true }, { requestId });
}
