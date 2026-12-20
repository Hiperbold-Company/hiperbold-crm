"use server";

/**
 * "Gerar link de pagamento" e "Revogar" na aba Plano do admin da plataforma (migration 1266). Mesmo gate das
 * escritas da assinatura (`assinaturaDaOrganizacao.ts`): admin da plataforma com escopo `full` e MFA em dia,
 * auditoria com IP. A organização vem do path da tela, conferida pela própria função do banco
 * (`billing_organizacao_nao_encontrada`).
 *
 * O link é endereço FIXO do CRM: o código aparece só aqui, na volta do "Gerar", e o banco guarda o hash.
 * Gerar outro revoga o anterior. O código nunca vai para log nem para a auditoria.
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { mfaEmDivida } from "@/lib/auth/server";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import { MENSAGEM_DA_RECUSA_DE_ESCRITA } from "@/lib/auth/recusa-de-escrita-de-admin";
import { gerarLinkDePagamento, revogarLinkDePagamento } from "@/lib/billing/link-de-pagamento/db-supabase";
import { env } from "@/lib/env";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

const entrada = z.object({ organizationId: z.string().uuid() });

export type ResultadoDoLinkDePagamento =
  | { ok: true; link: string; criadoEm: string }
  | { ok: false; error: string };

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

export async function gerarLinkDePagamentoDaEmpresa(input: { organizationId: string }): Promise<ResultadoDoLinkDePagamento> {
  const g = await gate();
  if (!g.ok) return g;
  const parsed = entrada.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const base = (env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/+$/, "");
  if (!URL.canParse(base)) return { ok: false, error: "O endereço do CRM não está configurado." };

  const orgId = parsed.data.organizationId;
  let gerado: Awaited<ReturnType<typeof gerarLinkDePagamento>>;
  try {
    gerado = await gerarLinkDePagamento(createAdminClient(), orgId, g.userId);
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
