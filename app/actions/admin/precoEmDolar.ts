"use server";

/**
 * O preço em USD de um plano (D-253, migration 1130): o que a Stripe cobra das
 * empresas dos EUA. O VALOR é decisão do dono do produto; esta ação só grava o
 * que o admin da plataforma digitou. Vazio = o plano não está à venda em USD
 * naquele ciclo, e a tela dos EUA diz isso.
 *
 * Grava na versão ATIVA do plano, sem criar versão nova: a assinatura já criada
 * na Stripe mantém o preço com que nasceu (o Checkout cria o preço na hora), e
 * nenhum contrato em BRL depende destas colunas.
 *
 * Admin da plataforma com escopo `full` e MFA em dia pelo portão comum
 * (`escritaDeAdminOuRecusa`), Zod, auditoria.
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import { MENSAGEM_DA_RECUSA_DE_ESCRITA } from "@/lib/auth/recusa-de-escrita-de-admin";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { createAdminClient } from "@/lib/supabase/admin";

const centavos = z.number().int().positive().max(100_000_000).nullable();

const entrada = z.object({
  planCode: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/),
  mensal: centavos,
  semestral: centavos,
  anual: centavos,
});

export type ResultadoDoPrecoEmDolar = { ok: true } | { ok: false; error: string };

export async function definirPrecoEmDolar(input: z.input<typeof entrada>): Promise<ResultadoDoPrecoEmDolar> {
  const escrita = await escritaDeAdminOuRecusa();
  if (!escrita.ok) return { ok: false, error: MENSAGEM_DA_RECUSA_DE_ESCRITA[escrita.error] };
  const { user } = escrita.ctx;

  const parsed = entrada.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Valores inválidos. Use centavos de dólar, maiores que zero, ou deixe vazio." };

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("billing_plans")
    .update({
      price_monthly_usd_cents: parsed.data.mensal,
      price_semiannual_usd_cents: parsed.data.semestral,
      price_yearly_usd_cents: parsed.data.anual,
    })
    .eq("code", parsed.data.planCode)
    .eq("active", true)
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, error: "Não foi possível gravar o preço agora." };
  if (!data) return { ok: false, error: "Plano não encontrado." };

  const hdrs = await headers();
  await audit({
    action: "billing.plan_usd_price_set",
    actorUserId: user.id,
    actingAsPlatformAdmin: true,
    resourceType: "billing_plan",
    resourceId: (data as { id: string }).id,
    metadata: {
      plan_code: parsed.data.planCode,
      mensal_usd_cents: parsed.data.mensal,
      semestral_usd_cents: parsed.data.semestral,
      anual_usd_cents: parsed.data.anual,
    },
    requestId: hdrs.get("x-request-id"),
    ip: ipDoCliente(hdrs),
    userAgent: hdrs.get("user-agent"),
  });

  revalidatePath("/admin/sistema/cobranca");
  return { ok: true };
}
