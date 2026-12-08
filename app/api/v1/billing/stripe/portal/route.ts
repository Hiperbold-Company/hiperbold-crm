/**
 * POST /api/v1/billing/stripe/portal: abre o Billing Portal da Stripe (trocar
 * cartão, cancelar no fim do período) para o customer gravado da organização
 * da sessão. Devolve `{ data: { url } }`. As opções do portal (o que o cliente
 * pode fazer lá) são configuradas no painel da Stripe.
 */
import { randomUUID } from "node:crypto";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { urlsDeVoltaDaStripe } from "@/lib/billing/stripe/checkout";
import { criarClienteStripePlanos, ErroDaStripePlanos } from "@/lib/billing/stripe/cliente";
import { clienteStripeDaOrganizacao } from "@/lib/billing/stripe/db-supabase";
import { portaoDaStripe } from "@/lib/billing/stripe/rota";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MENSAGEM_FALHA = "Não conseguimos abrir o portal de pagamento. Tente de novo em instantes.";

export async function POST(request: Request): Promise<Response> {
  const requestId = request.headers.get("x-request-id") ?? randomUUID();
  // Acompanhamento de suporte só leitura não cria cobrança (guarda de efeito, antes de tudo).
  const negado = await requireSupportWrite();
  if (negado) return negado;
  // Só a chave da Stripe: com a venda desligada, quem já assina ainda troca o cartão e cancela.
  const portao = await portaoDaStripe(requestId, "portal");
  if (!portao.ok) return portao.response;
  const { t, orgId, user, admin, config } = portao;

  const taxa = await checkRateLimit(`stripe-planos-portal:${orgId}`, 10, 60);
  if (!taxa.allowed) {
    return fail("rate_limited", t("Muitas tentativas seguidas. Aguarde um minuto e tente de novo."), 429, {
      requestId,
      headers: { "Retry-After": "60" },
    });
  }
  const urls = urlsDeVoltaDaStripe(env.NEXT_PUBLIC_APP_URL);
  if (!urls) return fail("erro_interno", t(MENSAGEM_FALHA), 500, { requestId });

  try {
    const customer = await clienteStripeDaOrganizacao(admin, orgId, config.modo);
    if (!customer) {
      return fail("sem_assinatura_stripe", t("Sua empresa ainda não tem assinatura pela Stripe."), 404, { requestId });
    }
    const url = await criarClienteStripePlanos({ chave: config.chave }).criarSessaoDoPortal(customer, urls.portal);
    await audit({
      action: "billing.stripe_portal_opened",
      actorUserId: user.id,
      organizationId: orgId,
      resourceType: "organization",
      resourceId: orgId,
      metadata: { modo: config.modo },
      requestId,
    });
    return ok({ url }, { requestId, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const codigo = err instanceof ErroDaStripePlanos ? "provedor_indisponivel" : "erro_interno";
    logger.error("stripe_planos_portal_falhou", { requestId, codigo });
    return fail(codigo, t(MENSAGEM_FALHA), codigo === "provedor_indisponivel" ? 502 : 500, { requestId });
  }
}
