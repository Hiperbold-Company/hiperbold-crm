/**
 * POST /api/v1/notifications/push/test — "Enviar aviso de teste": um push fixo
 * só para os aparelhos da PRÓPRIA pessoa, na organização da sessão. Sai pelo
 * funil (`enviarPushAoUsuario`), então vale a redação da tela bloqueada.
 */
import { randomUUID } from "node:crypto";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { traduzir } from "@/lib/i18n/dicionario";
import { vapidPronto } from "@/lib/notifications/vapid";
import { enviarPushAoUsuario } from "@/lib/notifications/web_push";

export const dynamic = "force-dynamic";

const TETO_DO_TESTE = 3;
const JANELA_DO_TESTE_SEG = 60;

export async function POST(): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "push_subscriptions" });
  if (!authz.ok) return authz.response;
  const { user, org } = authz;
  const t = (texto: string) => traduzir(texto, user.idioma);

  if (!vapidPronto()) {
    return fail("unavailable", t("Os avisos no celular não estão configurados nesta instalação."), 503, {
      requestId,
    });
  }

  const limite = await checkRateLimit(`push-test:${user.id}`, TETO_DO_TESTE, JANELA_DO_TESTE_SEG);
  if (!limite.allowed) {
    return fail("rate_limited", t("Muitos testes seguidos. Espere um minuto e tente de novo."), 429, {
      requestId,
      headers: { "Retry-After": String(JANELA_DO_TESTE_SEG) },
    });
  }

  const { sent } = await enviarPushAoUsuario(org.orgId, user.id, {
    title: t("Aviso de teste"),
    body: t("Está funcionando: este aparelho recebe os avisos."),
    tag: "push-test",
    href: "/app/settings/aplicativo",
  });

  void audit({
    action: "notification_prefs.push_test_sent",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "push_subscription",
    requestId,
    metadata: { channel: "web_push", enviados: sent },
  });

  return ok({ sent }, { requestId });
}
