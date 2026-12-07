import "server-only";

/**
 * O que a tela Assinar recebe quando quem cobra é a Stripe (empresa dos EUA,
 * D-253). O provedor e a disponibilidade são decididos AQUI, no servidor; a
 * tela só desenha. Por plano, se há preço em USD (o valor é decisão do dono
 * do produto e fica vazio até ele preencher no admin). Nunca lança.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Logger } from "@/lib/agent-engine/obs/logger";
import { compraLigada } from "@/lib/billing/asaas/config";
import { temPrecoEmDolar, type PrecosEmDolar } from "@/lib/billing/stripe/checkout";
import { configDaStripePlanos } from "@/lib/billing/stripe/config";
import { estadoStripeDoContrato, planosAVendaEmDolar } from "@/lib/billing/stripe/db-supabase";

export interface PlanoDaStripeNaTela {
  code: string;
  name: string;
  /** Centavos de dólar por ciclo; `null` = sem preço nesse ciclo. */
  usd: PrecosEmDolar;
  temPrecoUsd: boolean;
}

export interface DadosDaAssinaturaPelaStripe {
  provedor: "stripe";
  /** A instalação configurou a Stripe e a compra pelo cliente está ligada. Falso: aviso, sem botões. */
  stripeDisponivel: boolean;
  planos: PlanoDaStripeNaTela[];
  planoAtualCode: string | null;
  /** Já há assinatura viva pela Stripe: a tela oferece Gerenciar pagamento, não Assinar. */
  assinaturaAtivaPelaStripe: boolean;
  leituraFalhou: boolean;
}

export async function dadosDaAssinaturaPelaStripe(
  admin: SupabaseClient,
  organizationId: string,
  log?: Logger,
): Promise<DadosDaAssinaturaPelaStripe> {
  const config = configDaStripePlanos();
  const stripeDisponivel = config.habilitado && (await compraLigada(admin, true));
  try {
    const [planos, contrato] = await Promise.all([planosAVendaEmDolar(admin), estadoStripeDoContrato(admin, organizationId)]);
    const vivo = contrato !== null && ["avaliacao", "ativa", "atrasada"].includes(contrato.status);
    return {
      provedor: "stripe",
      stripeDisponivel,
      planos: planos.map((p) => ({ code: p.code, name: p.name, usd: p.usd, temPrecoUsd: temPrecoEmDolar(p) })),
      planoAtualCode: vivo ? contrato.planCode : null,
      assinaturaAtivaPelaStripe:
        contrato !== null && contrato.stripeSubscriptionId !== null && contrato.stripeEncerradaEm === null,
      leituraFalhou: false,
    };
  } catch (err) {
    log?.error("[assinar] leitura da Stripe falhou", { erro: (err instanceof Error ? err.message : String(err)).slice(0, 200) });
    return { provedor: "stripe", stripeDisponivel, planos: [], planoAtualCode: null, assinaturaAtivaPelaStripe: false, leituraFalhou: true };
  }
}
