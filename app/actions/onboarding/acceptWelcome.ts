"use server";

/**
 * Server Action: completes the welcome step. Updates `display_name`/`timezone`
 * on the org and stamps `onboarding_state.welcome` with accepted_at + meta.
 */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { termosDoPais } from "@/lib/legal/termos-do-pais";
import { welcomeSchema } from "@/lib/schemas/onboarding";
import { decidirTrocaDePaisNoOnboarding } from "@/lib/onboarding/troca-de-pais";
import { requireOnboardingCtx, patchOnboardingState, OnboardingError, type DadosDaOrgNoOnboarding } from "./_shared";

export type AcceptWelcomeResult =
  | { ok: true }
  | {
      ok: false;
      error:
        | "auth_required"
        | "no_active_org"
        | "forbidden"
        | "invalid_input"
        | "db_error"
        | "pais_com_assinatura_viva"
        | "pais_com_checkout_stripe_aberto";
      details?: unknown;
    };

export async function acceptWelcome(formData: FormData): Promise<AcceptWelcomeResult> {
  // A aba de boas-vindas foi aberta para UMA organização; é ela que este
  // submit deve atingir, mesmo que a org ativa tenha mudado em outra aba.
  const orgIdDaAba = String(formData.get("organization_id") ?? "").trim() || undefined;

  let ctx;
  try {
    // `permitirConcluido`: organização já configurada em OUTRA aba não é recusada
    // aqui; quem recusa a escrita é o `soNoWizard` abaixo (#2113), e a tela segue
    // para a caixa de entrada (#2146). As boas-vindas vêm ANTES do pagamento.
    ctx = await requireOnboardingCtx({ semGuardaDePlano: true, permitirConcluido: true, orgIdDaAba });
  } catch (err) {
    if (err instanceof OnboardingError) return { ok: false, error: err.code as never };
    throw err;
  }

  const raw = {
    display_name: String(formData.get("display_name") ?? "").trim(),
    o_que_faz: String(formData.get("o_que_faz") ?? "").trim() || undefined,
    timezone: String(formData.get("timezone") ?? "America/Sao_Paulo"),
    country: String(formData.get("country") ?? "").trim() || undefined,
  };

  let input;
  try {
    input = welcomeSchema.parse(raw);
  } catch (err) {
    if (err instanceof z.ZodError) {
      return { ok: false, error: "invalid_input", details: err.flatten() };
    }
    throw err;
  }

  // O país escolhido aqui define a moeda da assinatura. A regra (empresa já configurada primeiro,
  // só a troca de verdade, trava de assinatura viva, moeda pelo país) mora em
  // `lib/onboarding/troca-de-pais.ts`, a mesma do passo de pagamento. País e moeda vão no MESMO
  // UPDATE das boas-vindas, sob `soNoWizard`.
  const dadosDaOrg: DadosDaOrgNoOnboarding = { display_name: input.display_name, timezone: input.timezone };
  let paisTrocado: string | null = null;
  if (input.country) {
    const decisao = await decidirTrocaDePaisNoOnboarding(createAdminClient(), ctx.orgId, input.country);
    if (!decisao.ok) {
      // #2146: aba antiga numa empresa já configurada segue para a caixa de entrada, como a
      // recusa do `soNoWizard` abaixo — e não vê um aviso de país que não se aplica.
      if (decisao.error === "org_ja_configurada") redirect("/app/inbox");
      return decisao.error === "pais_com_assinatura_viva" || decisao.error === "pais_com_checkout_stripe_aberto"
        ? { ok: false, error: decisao.error }
        : { ok: false, error: "db_error", details: decisao.details };
    }
    if (decisao.troca) {
      paisTrocado = decisao.troca.country;
      dadosDaOrg.country = decisao.troca.country;
      if (decisao.troca.currency) dadosDaOrg.currency = decisao.troca.currency;
    }
  }

  // Qual texto dos Termos foi aceito depende do país (`termosDoPais`): Estados Unidos, o inglês; os demais,
  // o português. Com país no formulário, é ele (a troca acima já foi decidida); sem país, o da organização,
  // lido no servidor. Leitura que falha recusa: gravar a versão de outro texto seria pior que pedir de novo.
  let paisDoAceite: string | null = input.country ?? null;
  if (!input.country) {
    const { data, error } = await createAdminClient()
      .from("organizations")
      .select("country")
      .eq("id", ctx.orgId)
      .maybeSingle();
    if (error) return { ok: false, error: "db_error", details: error.message };
    paisDoAceite = (data as { country?: string | null } | null)?.country ?? null;
  }
  const versaoDosTermos = termosDoPais(paisDoAceite).versao;

  try {
    await patchOnboardingState(
      ctx.orgId,
      {
        welcome: {
          // B4: a data do aceite é SEMPRE a hora do servidor, ao lado da versão dos Termos. Nada que
          // venha do navegador (nem o campo opcional `accepted_terms_at` do schema) entra aqui.
          accepted_at: new Date().toISOString(),
          terms_version: versaoDosTermos,
          timezone: input.timezone,
          display_name: input.display_name,
          ...(input.o_que_faz ? { o_que_faz: input.o_que_faz } : {}),
        },
      },
      dadosDaOrg,
      { soNoWizard: true },
    );
  } catch (err) {
    if (err instanceof OnboardingError) {
      // #2146: a recusa está certa — a organização já terminou o wizard em
      // OUTRA aba e nada pode ser gravado —, só a tela estava errada. Qualquer
      // `OnboardingError` virava `db_error`, então a pessoa via
      // "Falha: db_error" com o detalhe "Organização já configurada." — um
      // erro de banco que não aconteceu. Quem chegou aqui já está
      // configurado: em vez de devolver um código que a tela exibe como
      // falha, segue direto para a caixa de entrada, que era para onde o
      // onboarding o levaria em seguida. Todos os OUTROS códigos seguem com
      // o mapeamento de antes, sem mudança nenhuma.
      if (err.code === "org_ja_configurada") redirect("/app/inbox");
      return { ok: false, error: "db_error", details: err.message };
    }
    throw err;
  }

  // MEDIDO percorrendo o wizard: o cabeçalho continuava dizendo "Minha Empresa"
  // (o nome que o instalador deixa) durante TODO o resto do onboarding, mesmo
  // com o banco já gravado com o nome novo. O layout do onboarding é
  // compartilhado entre os passos e o App Router não o re-renderiza numa
  // navegação dentro da mesma árvore — então ele servia o nome do primeiro
  // render até um recarregamento completo.
  //
  // A pessoa acabou de dizer como se chama o negócio dela e o sistema seguia
  // chamando-o de outra coisa. Invalidar o layout é o que faz o nome novo
  // aparecer no passo seguinte.
  revalidatePath("/onboarding", "layout");

  await audit({
    action: "onboarding.welcome_completed",
    actorUserId: ctx.userId,
    organizationId: ctx.orgId,
    resourceType: "organization",
    resourceId: ctx.orgId,
    // O ramo NÃO entra no audit: é texto livre que o dono escreveu, e o audit
    // é append-only com retenção de 5 anos — nada que a anonimização da LGPD
    // não alcance depois deve cair lá por conveniência de diagnóstico.
    metadata: {
      display_name: input.display_name,
      timezone: input.timezone,
      terms_version: versaoDosTermos,
      ...(paisTrocado ? { country: paisTrocado, currency: dadosDaOrg.currency ?? null } : {}),
    },
  });

  redirect("/onboarding");
}
