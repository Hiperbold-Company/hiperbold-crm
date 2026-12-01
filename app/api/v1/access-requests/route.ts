import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/access-requests — "Pedir acesso" da tela 403.
 *
 * Qualquer membro (viewer ou acima) pode pedir; quem decide é um administrador,
 * em Equipe › Permissões. O pedido vira um aviso na Central de CADA administrador
 * (`para_user_id`) e um e-mail, se houver e-mail configurado. Um pedido por
 * pessoa por tela a cada 24 h, no máximo 5 telas por pessoa por dia e um e-mail por pessoa por dia. A organização é SEMPRE a da sessão.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail, ok } from "@/lib/api/wrappers";
import { corpoDoPedidoSchema, pedirAcesso } from "@/lib/acesso/pedir-acesso";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const TETO_POR_HORA = 20;

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "access_requests" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const teto = await checkRateLimit(`access-request:${authz.user.id}`, TETO_POR_HORA, 3600);
  if (!teto.allowed) {
    return fail("rate_limited", t("Muitos pedidos. Tente de novo mais tarde."), 429, { requestId });
  }

  const bruto = await req.json().catch(() => null);
  const parsed = corpoDoPedidoSchema.safeParse(bruto);
  if (!parsed.success) {
    return fail("invalid_request", t("Não foi possível entender o pedido."), 400, { requestId });
  }

  try {
    const r = await pedirAcesso({
      admin: createAdminClient(),
      organizationId: authz.org.orgId,
      userId: authz.user.id,
      requestId,
      corpo: parsed.data,
    });
    if (r.status === "sem_administrador") {
      return fail("no_admin", t("Não há administrador para avisar. Fale com quem cuida do sistema."), 409, { requestId });
    }
    if (r.status === "limite_diario") {
      return fail("daily_limit_reached", t("Você já fez muitos pedidos hoje. Tente de novo amanhã."), 429, { requestId });
    }
    return ok({ status: r.status }, { requestId, status: r.status === "enviado" ? 201 : 200 });
  } catch (err) {
    logger.error("[access-requests] falhou", { detail: err instanceof Error ? err.message : String(err) });
    return fail("internal_error", t("Não foi possível enviar o pedido agora."), 500, { requestId });
  }
}
