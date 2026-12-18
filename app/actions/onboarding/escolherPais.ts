"use server";

/**
 * Server Action: o país escolhido no PASSO DE PAGAMENTO do onboarding.
 *
 * Na instalação em que o cliente paga antes de configurar (`pagarPrimeiro`), as
 * boas-vindas não aparecem, e o país (que decide a moeda da assinatura: Stripe
 * em dólar para os Estados Unidos, Asaas em real para o resto) seria o palpite
 * do cadastro sem chance de correção antes de pagar. Este passo pergunta, e a
 * tela recarrega os planos no provedor certo.
 *
 * A regra é a MESMA das boas-vindas (`decidirTrocaDePaisNoOnboarding`), e a
 * gravação também (`patchOnboardingState` com `soNoWizard`): só enquanto o
 * onboarding não terminou, papel admin, MFA e sem acompanhamento de suporte
 * (`requireOnboardingCtx`). `semGuardaDePlano`: é justamente o passo do plano.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { CAMINHO_DO_PASSO_PLANO } from "@/lib/onboarding/contexto";
import { paisDoOnboardingSchema } from "@/lib/schemas/onboarding";
import { createAdminClient } from "@/lib/supabase/admin";

import { decidirTrocaDePaisNoOnboarding } from "@/lib/onboarding/troca-de-pais";
import { OnboardingError, patchOnboardingState, requireOnboardingCtx } from "./_shared";

export type EscolherPaisResult =
  | { ok: true; trocou: boolean }
  | {
      ok: false;
      error:
        | "auth_required"
        | "no_active_org"
        | "forbidden"
        | "mfa_required"
        | "invalid_input"
        | "org_ja_configurada"
        | "pais_com_assinatura_viva"
        | "pais_com_checkout_stripe_aberto"
        | "db_error";
    };

const entradaSchema = z.object({
  country: paisDoOnboardingSchema,
  organization_id: z.string().uuid().optional(),
});

export async function escolherPaisDoOnboarding(entrada: {
  country: string;
  organization_id?: string;
}): Promise<EscolherPaisResult> {
  const parsed = entradaSchema.safeParse(entrada);
  if (!parsed.success) return { ok: false, error: "invalid_input" };

  let ctx;
  try {
    ctx = await requireOnboardingCtx({ semGuardaDePlano: true, orgIdDaAba: parsed.data.organization_id });
  } catch (err) {
    if (err instanceof OnboardingError) {
      // `forbidden` também cobre "onboarding já concluído"; os demais códigos passam como estão.
      const code = err.code;
      return {
        ok: false,
        error:
          code === "auth_required" || code === "no_active_org" || code === "forbidden" || code === "mfa_required"
            ? code
            : "db_error",
      };
    }
    throw err;
  }

  const decisao = await decidirTrocaDePaisNoOnboarding(createAdminClient(), ctx.orgId, parsed.data.country);
  if (!decisao.ok) return { ok: false, error: decisao.error };
  if (!decisao.troca) return { ok: true, trocou: false };

  try {
    // Estado do onboarding intacto (patch vazio); país e moeda no mesmo UPDATE condicional.
    await patchOnboardingState(ctx.orgId, {}, decisao.troca, { soNoWizard: true });
  } catch (err) {
    if (err instanceof OnboardingError) {
      return { ok: false, error: err.code === "org_ja_configurada" ? "org_ja_configurada" : "db_error" };
    }
    throw err;
  }

  await audit({
    action: "org.updated",
    actorUserId: ctx.userId,
    organizationId: ctx.orgId,
    resourceType: "organization",
    resourceId: ctx.orgId,
    metadata: {
      fields_changed: decisao.troca.currency ? ["country", "currency"] : ["country"],
      country: decisao.troca.country,
      currency: decisao.troca.currency ?? null,
      via: "onboarding_plano",
    },
  });

  // Os planos do passo são montados no servidor pelo provedor da organização: recarregar é o que
  // troca a tela de Asaas/real para Stripe/dólar (e vice-versa).
  revalidatePath(CAMINHO_DO_PASSO_PLANO);
  return { ok: true, trocou: true };
}
