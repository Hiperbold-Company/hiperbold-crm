import "server-only";

/**
 * O portão comum das rotas da Stripe dos planos (checkout, portal, estado):
 * papel `admin`
 * (com a MFA em dia que `requireRole` já cobra), organização SEMPRE da sessão,
 * e a Stripe disponível para ela (provedor Stripe pelo contrato ou, sem
 * assinatura viva, pelo país US; chave da instalação; compra pelo cliente
 * ligada). Mensagens em pt-BR traduzidas para o idioma de quem chamou.
 */
import type { NextResponse } from "next/server";

import { fail, type ApiError } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import type { AuthUser } from "@/lib/auth/types";
import { compraLigada } from "@/lib/billing/asaas/config";
import { traduzir } from "@/lib/i18n/dicionario";
import { createAdminClient } from "@/lib/supabase/admin";

import { configDaStripePlanos, type ConfigStripePlanos } from "./config";
import { provedorDaOrganizacao } from "./db-supabase";

export const MENSAGEM_STRIPE_DESLIGADA = "O pagamento on-line ainda não está disponível. Fale com o suporte para assinar.";
export const MENSAGEM_NAO_E_STRIPE = "A assinatura desta empresa não é pela Stripe.";

export type PortaoDaStripe =
  | {
      ok: true;
      user: AuthUser;
      orgId: string;
      t: (texto: string) => string;
      admin: ReturnType<typeof createAdminClient>;
      config: Extract<ConfigStripePlanos, { habilitado: true }>;
    }
  | { ok: false; response: NextResponse<ApiError> | Response };

/** A guarda de acompanhamento (`requireSupportWrite`) fica na própria rota, antes do efeito, onde o gate a lê. */
export async function portaoDaStripe(requestId: string | undefined): Promise<PortaoDaStripe> {
  const authz = await requireRole("admin", { requestId, resource: "billing_contracts" });
  if (!authz.ok) return { ok: false, response: authz.response };
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const admin = createAdminClient();

  // Contrato primeiro: quem assinou pela Stripe segue no portal dela mesmo que o país mude.
  // Leitura que falha recusa (nunca decide pelo país sozinho).
  let provedor: "asaas" | "stripe";
  try {
    provedor = (await provedorDaOrganizacao(admin, authz.org.orgId)).provedor;
  } catch {
    return { ok: false, response: fail("stripe_desligada", t(MENSAGEM_STRIPE_DESLIGADA), 503, { requestId }) };
  }
  if (provedor !== "stripe") {
    return { ok: false, response: fail("provedor_diferente", t(MENSAGEM_NAO_E_STRIPE), 409, { requestId }) };
  }
  const config = configDaStripePlanos();
  if (!config.habilitado || !(await compraLigada(admin, true))) {
    return { ok: false, response: fail("stripe_desligada", t(MENSAGEM_STRIPE_DESLIGADA), 503, { requestId }) };
  }
  return { ok: true, user: authz.user, orgId: authz.org.orgId, t, admin, config };
}
