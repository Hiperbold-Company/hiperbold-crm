"use server";

/**
 * "Gerar link de pagamento", "Salvar e-mail" (1319) e "Revogar" na aba Plano do admin da plataforma (migration 1266). Mesmo gate das
 * escritas da assinatura (`assinaturaDaOrganizacao.ts`): admin da plataforma com escopo `full` e MFA em dia,
 * auditoria com IP. A organização vem do path da tela, conferida pela própria função do banco
 * (`billing_organizacao_nao_encontrada`).
 *
 * O link é endereço FIXO do CRM: o código aparece só aqui, na volta do "Gerar", e o banco guarda o hash.
 * Gerar outro revoga o anterior. O código e o e-mail de cobrança nunca vão para log nem para a auditoria.
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { mfaEmDivida } from "@/lib/auth/server";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import { MENSAGEM_DA_RECUSA_DE_ESCRITA } from "@/lib/auth/recusa-de-escrita-de-admin";
import { gerarLinkDePagamento, revogarLinkDePagamento, trocarEmailDoLinkDePagamento } from "@/lib/billing/link-de-pagamento/db-supabase";
import { emailDeCobranca } from "@/lib/billing/link-de-pagamento/email";
import { codigoDoErro } from "@/lib/billing/stripe/checkout";
import { clienteStripeDaOrganizacao } from "@/lib/billing/stripe/db-supabase";
import { stripeDaInstalacao } from "@/lib/billing/stripe/expirar-checkout";
import { env } from "@/lib/env";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

const entrada = z.object({ organizationId: z.string().uuid() });
const entradaComEmail = entrada.extend({ email: emailDeCobranca });

export type ResultadoDoLinkDePagamento =
  | { ok: true; link: string; criadoEm: string }
  | { ok: false; error: string };

export type ResultadoDaTrocaDeEmail = { ok: true; email: string; stripeFalhou: boolean } | { ok: false; error: string };

export type ResultadoDaRevogacao = { ok: true; revogados: number } | { ok: false; error: string };

async function contexto() {
  const hdrs = await headers();
  return { requestId: hdrs.get("x-request-id"), ip: ipDoCliente(hdrs), userAgent: hdrs.get("user-agent") };
}

async function gate(): Promise<{ ok: true; userId: string } | { ok: false; error: string }> {
  // A guarda canônica de escrita de admin de plataforma: exige scope `full`
  // (suporte só-leitura não gera nem revoga link) e a prova do segundo fator.
  const escrita = await escritaDeAdminOuRecusa();
  if (!escrita.ok) return { ok: false, error: MENSAGEM_DA_RECUSA_DE_ESCRITA[escrita.error] };
  if (await mfaEmDivida()) return { ok: false, error: "Confirme a verificação em duas etapas." };
  return { ok: true, userId: escrita.ctx.user.id };
}

function recusaDaEntrada(erro: z.ZodError): string {
  return erro.issues.some((i) => i.path[0] === "email") ? "Informe um e-mail válido." : "Dados inválidos.";
}

export async function gerarLinkDePagamentoDaEmpresa(input: { organizationId: string; email: string }): Promise<ResultadoDoLinkDePagamento> {
  const g = await gate();
  if (!g.ok) return g;
  const parsed = entradaComEmail.safeParse(input);
  if (!parsed.success) return { ok: false, error: recusaDaEntrada(parsed.error) };
  const base = (env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/+$/, "");
  if (!URL.canParse(base)) return { ok: false, error: "O endereço do CRM não está configurado." };

  const orgId = parsed.data.organizationId;
  let gerado: Awaited<ReturnType<typeof gerarLinkDePagamento>>;
  try {
    gerado = await gerarLinkDePagamento(createAdminClient(), orgId, g.userId, parsed.data.email);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    logger.error("[linkDePagamento] gerar falhou", { organization_id: orgId, erro: msg.slice(0, 120) });
    return { ok: false, error: msg.includes("P0002") ? "Organização não encontrada." : "Não foi possível gerar o link. Tente de novo." };
  }

  const { requestId, ip, userAgent } = await contexto();
  await audit({
    action: "billing.payment_link_created",
    actorUserId: g.userId,
    actingAsPlatformAdmin: true,
    organizationId: orgId,
    resourceType: "organization",
    resourceId: orgId,
    metadata: { link_id: gerado.linkId, revogados: gerado.revogados },
    requestId,
    ip,
    userAgent,
  });
  revalidatePath(`/admin/tenants/${orgId}/plano`);
  return { ok: true, link: `${base}/pagar/${gerado.codigo}`, criadoEm: gerado.criadoEm };
}

/**
 * Leva o e-mail ao customer que a empresa JÁ tem na Stripe (quem já assina não passa de novo pelo "Pagar"). Nunca
 * cria customer. A falha não desfaz o link: a tela avisa e salvar de novo repete só esta parte.
 */
async function levarEmailAoCustomer(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  email: string,
): Promise<"alterada" | "sem_mudanca" | "falhou"> {
  try {
    const stripe = await stripeDaInstalacao();
    const customer = stripe && (await clienteStripeDaOrganizacao(admin, orgId, stripe.modo));
    if (!stripe || !customer) return "sem_mudanca";
    return (await stripe.cliente.definirEmailDoCliente(customer, email, { substituir: true })) ? "alterada" : "sem_mudanca";
  } catch (e) {
    logger.error("[linkDePagamento] e-mail não chegou à Stripe", { organization_id: orgId, erro: codigoDoErro(e) });
    return "falhou";
  }
}

/** Troca o e-mail de cobrança do link vivo (o endereço que o cliente já recebeu continua valendo) e o da Stripe. */
export async function salvarEmailDeCobrancaDoLink(input: { organizationId: string; email: string }): Promise<ResultadoDaTrocaDeEmail> {
  const g = await gate();
  if (!g.ok) return g;
  const parsed = entradaComEmail.safeParse(input);
  if (!parsed.success) return { ok: false, error: recusaDaEntrada(parsed.error) };
  const { organizationId: orgId, email } = parsed.data;
  const admin = createAdminClient();
  let troca: Awaited<ReturnType<typeof trocarEmailDoLinkDePagamento>>;
  try {
    troca = await trocarEmailDoLinkDePagamento(admin, orgId, email);
  } catch (e) {
    logger.error("[linkDePagamento] trocar e-mail falhou", { organization_id: orgId, erro: (e instanceof Error ? e.message : "").slice(0, 120) });
    return { ok: false, error: "Não foi possível salvar o e-mail de cobrança. Tente de novo." };
  }
  if (!troca) return { ok: false, error: "Esta empresa não tem mais um link ativo. Gere um novo." };
  const stripe = await levarEmailAoCustomer(admin, orgId, email);
  if (troca.mudou || stripe === "alterada") {
    const { requestId, ip, userAgent } = await contexto();
    await audit({
      action: "billing.payment_link_email_changed",
      actorUserId: g.userId,
      actingAsPlatformAdmin: true,
      organizationId: orgId,
      resourceType: "organization",
      resourceId: orgId,
      metadata: { link_id: troca.linkId, link_alterado: troca.mudou, stripe_alterada: stripe === "alterada" },
      requestId,
      ip,
      userAgent,
    });
  }
  revalidatePath(`/admin/tenants/${orgId}/plano`);
  return { ok: true, email, stripeFalhou: stripe === "falhou" };
}

export async function revogarLinkDePagamentoDaEmpresa(input: { organizationId: string }): Promise<ResultadoDaRevogacao> {
  const g = await gate();
  if (!g.ok) return g;
  const parsed = entrada.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const orgId = parsed.data.organizationId;
  let revogados: number;
  try {
    revogados = await revogarLinkDePagamento(createAdminClient(), orgId, g.userId);
  } catch (e) {
    logger.error("[linkDePagamento] revogar falhou", { organization_id: orgId, erro: (e instanceof Error ? e.message : "").slice(0, 120) });
    return { ok: false, error: "Não foi possível revogar o link. Tente de novo." };
  }
  if (revogados > 0) {
    const { requestId, ip, userAgent } = await contexto();
    await audit({
      action: "billing.payment_link_revoked",
      actorUserId: g.userId,
      actingAsPlatformAdmin: true,
      organizationId: orgId,
      resourceType: "organization",
      resourceId: orgId,
      metadata: { revogados },
      requestId,
      ip,
      userAgent,
    });
  }
  revalidatePath(`/admin/tenants/${orgId}/plano`);
  return { ok: true, revogados };
}
