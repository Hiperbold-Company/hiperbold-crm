/**
 * POST /api/v1/billing/stripe/checkout: cria a Checkout Session da Stripe para
 * a empresa dos EUA assinar um plano (D-253). Devolve `{ data: { url } }`; a
 * tela redireciona. Quem confirma a assinatura é o webhook, nunca a volta.
 * Organização da sessão (portão), nunca do corpo; erros no `fail()` padrão.
 */
import { randomUUID } from "node:crypto";

import { z } from "zod";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { CICLOS_STRIPE, iniciarCheckoutStripe, type CodigoDaRecusa } from "@/lib/billing/stripe/checkout";
import { MENSAGEM_PERIODO_OU_COBRANCA_EM_ABERTO } from "@/lib/billing/stripe/provedor";
import { criarClienteStripePlanos } from "@/lib/billing/stripe/cliente";
import { dbDaStripePlanos } from "@/lib/billing/stripe/db-supabase";
import { portaoDaStripe } from "@/lib/billing/stripe/rota";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { env } from "@/lib/env";
import { termosDoPais } from "@/lib/legal/termos-do-pais";
import { logger } from "@/lib/logger";
import { precisaPagarAntesDeConfigurar } from "@/lib/onboarding/precisa-pagar";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const entrada = z.object({
  plan_code: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/),
  ciclo: z.enum(CICLOS_STRIPE),
  termos_versao: z.string().min(1).max(40),
  chave: z.string().uuid().optional(),
});

const RECUSAS: Record<CodigoDaRecusa, { status: number; mensagem: string }> = {
  plano_indisponivel: { status: 404, mensagem: "Este plano não está à venda." },
  sem_preco_em_usd: { status: 422, mensagem: "Este plano ainda não está disponível em dólar." },
  assinatura_ativa: { status: 409, mensagem: "Sua empresa já tem uma assinatura ativa. Use Gerenciar pagamento." },
  periodo_ou_cobranca_em_aberto: { status: 409, mensagem: MENSAGEM_PERIODO_OU_COBRANCA_EM_ABERTO },
  provedor_indisponivel: { status: 502, mensagem: "Não conseguimos iniciar o pagamento. Tente de novo em instantes." },
  erro_interno: { status: 500, mensagem: "Não conseguimos iniciar o pagamento. Tente de novo em instantes." },
};

export async function POST(request: Request): Promise<Response> {
  const requestId = request.headers.get("x-request-id") ?? randomUUID();
  // Acompanhamento de suporte só leitura não cria cobrança (guarda de efeito, antes de tudo).
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const portao = await portaoDaStripe(requestId);
  if (!portao.ok) return portao.response;
  const { t, orgId, user, admin, config, pais } = portao;
  // O texto dos Termos que vale é o do país da empresa (Estados Unidos: o inglês); a compra aceita essa versão e só ela.
  const versaoDosTermos = termosDoPais(pais).versao;

  const corpo = entrada.safeParse(await request.json().catch(() => null));
  if (!corpo.success) {
    return fail("validation_failed", t("Dados inválidos. Confira e tente de novo."), 422, { requestId });
  }
  if (corpo.data.termos_versao !== versaoDosTermos) {
    return fail("termos_desatualizados", t("Os Termos de Uso foram atualizados. Recarregue a página e aceite de novo para continuar."), 409, { requestId });
  }
  const taxa = await checkRateLimit(`stripe-planos-checkout:${orgId}`, 10, 60);
  if (!taxa.allowed) {
    return fail("rate_limited", t("Muitas tentativas seguidas. Aguarde um minuto e tente de novo."), 429, {
      requestId,
      headers: { "Retry-After": "60" },
    });
  }

  // A volta do Checkout depende de onde a compra nasceu, e quem decide é o servidor (como o Asaas faz
  // em `compraDoPlano`): cliente novo no passo de pagamento volta ao onboarding; o resto, a Configurações.
  const origem = (await precisaPagarAntesDeConfigurar(admin, orgId)) ? "onboarding" : "configuracoes";

  try {
    const r = await iniciarCheckoutStripe(
      {
        db: dbDaStripePlanos(admin),
        cliente: criarClienteStripePlanos({ chave: config.chave }),
        modo: config.modo,
        urlDoApp: env.NEXT_PUBLIC_APP_URL,
        origem,
      },
      {
        organizationId: orgId,
        actorId: user.id,
        planCode: corpo.data.plan_code,
        ciclo: corpo.data.ciclo,
        termosVersao: versaoDosTermos,
        ...(corpo.data.chave ? { chave: corpo.data.chave } : {}),
      },
    );
    if (!r.ok) {
      const recusa = RECUSAS[r.codigo];
      return fail(r.codigo, t(recusa.mensagem), recusa.status, { requestId });
    }
    await audit({
      action: "billing.stripe_checkout_created",
      actorUserId: user.id,
      organizationId: orgId,
      resourceType: "organization",
      resourceId: orgId,
      metadata: { plan_code: corpo.data.plan_code, ciclo: corpo.data.ciclo, termos_versao: versaoDosTermos, modo: config.modo },
      requestId,
    });
    return ok({ url: r.url }, { requestId, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    logger.error("stripe_planos_checkout_falhou", {
      requestId,
      erro: (err instanceof Error ? err.message : "desconhecido").slice(0, 120),
    });
    return fail("erro_interno", t(RECUSAS.erro_interno.mensagem), 500, { requestId });
  }
}
