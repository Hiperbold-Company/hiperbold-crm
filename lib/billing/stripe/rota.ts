import "server-only";

/**
 * O portão comum das rotas da Stripe dos planos (checkout, portal, estado):
 * papel `admin`
 * (com a MFA em dia que `requireRole` já cobra), organização SEMPRE da sessão,
 * e a Stripe disponível para ela (provedor Stripe pelo contrato ou, sem
 * assinatura viva, pelo país US; chave da instalação; compra pelo cliente
 * ligada). Mensagens em pt-BR traduzidas para o idioma de quem chamou.
 *
 * `uso: "portal"` exige só a chave da Stripe configurada (como o webhook):
 * `STRIPE_PLANOS_ENABLED` e a compra pelo cliente desligadas não prendem quem
 * já assina, que segue podendo trocar o cartão e cancelar (decisão 18, a mesma
 * do cancelar do Asaas em `app/actions/settings/compraDoPlano.ts`). O checkout
 * (`uso: "venda"`, o padrão) segue com o portão completo.
 */
import type { NextResponse } from "next/server";

import { fail, type ApiError } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import type { AuthUser } from "@/lib/auth/types";
import { compraLigada } from "@/lib/billing/asaas/config";
import { traduzir } from "@/lib/i18n/dicionario";
import { createAdminClient } from "@/lib/supabase/admin";

import { configDaChaveStripePlanos, configDaStripePlanos, type ConfigStripePlanos } from "./config";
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
      /** `organizations.country`, da mesma leitura que decidiu o provedor: escolhe o texto dos Termos (`termosDoPais`). */
      pais: string | null;
    }
  | { ok: false; response: NextResponse<ApiError> | Response };

/**
 * A parte do portão de venda que não depende de quem chamou: a organização é da Stripe (contrato primeiro, país
 * depois; leitura que falha recusa) e a venda está ligada (chave, `STRIPE_PLANOS_ENABLED` e compra pelo cliente).
 * O checkout logado (pela sessão) e o link de pagamento (`/pagar/<código>`, pela organização do link) usam a
 * mesma régua.
 */
export async function vendaPelaStripe(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
): Promise<
  | { ok: true; config: Extract<ConfigStripePlanos, { habilitado: true }> }
  | { ok: false; motivo: "stripe_desligada" | "provedor_diferente" }
> {
  let provedor: "asaas" | "stripe";
  try {
    provedor = (await provedorDaOrganizacao(admin, orgId)).provedor;
  } catch {
    return { ok: false, motivo: "stripe_desligada" };
  }
  if (provedor !== "stripe") return { ok: false, motivo: "provedor_diferente" };
  const config = configDaStripePlanos();
  if (!config.habilitado || !(await compraLigada(admin, true))) return { ok: false, motivo: "stripe_desligada" };
  return { ok: true, config };
}

/** A guarda de acompanhamento (`requireSupportWrite`) fica na própria rota, antes do efeito, onde o gate a lê. */
export async function portaoDaStripe(
  requestId: string | undefined,
  uso: "venda" | "portal" = "venda",
): Promise<PortaoDaStripe> {
  const authz = await requireRole("admin", { requestId, resource: "billing_contracts" });
  if (!authz.ok) return { ok: false, response: authz.response };
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const admin = createAdminClient();

  // Contrato primeiro: quem assinou pela Stripe segue no portal dela mesmo que o país mude.
  // Leitura que falha recusa (nunca decide pelo país sozinho).
  let provedor: "asaas" | "stripe";
  let pais: string | null;
  try {
    ({ provedor, pais } = await provedorDaOrganizacao(admin, authz.org.orgId));
  } catch {
    return { ok: false, response: fail("stripe_desligada", t(MENSAGEM_STRIPE_DESLIGADA), 503, { requestId }) };
  }
  if (provedor !== "stripe") {
    return { ok: false, response: fail("provedor_diferente", t(MENSAGEM_NAO_E_STRIPE), 409, { requestId }) };
  }
  if (uso === "portal") {
    const config = configDaChaveStripePlanos();
    if (!config.habilitado) {
      return { ok: false, response: fail("stripe_desligada", t(MENSAGEM_STRIPE_DESLIGADA), 503, { requestId }) };
    }
    return { ok: true, user: authz.user, orgId: authz.org.orgId, t, admin, config, pais };
  }
  const venda = await vendaPelaStripe(admin, authz.org.orgId);
  if (!venda.ok) {
    return { ok: false, response: fail("stripe_desligada", t(MENSAGEM_STRIPE_DESLIGADA), 503, { requestId }) };
  }
  return { ok: true, user: authz.user, orgId: authz.org.orgId, t, admin, config: venda.config, pais };
}
