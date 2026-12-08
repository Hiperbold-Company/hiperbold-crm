"use server";

/**
 * Server Action: completes the welcome step. Updates `display_name`/`timezone`
 * on the org and stamps `onboarding_state.welcome` with accepted_at + meta.
 */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { moedaDoPais } from "@/lib/auth/perfil-da-empresa-nova";
import { paisNormalizado } from "@/lib/billing/stripe/provedor";
import { ERRO_PAIS_COM_ASSINATURA_VIVA, recusaDaTrocaDePais } from "@/lib/organizacao/configuracao";
import { createAdminClient } from "@/lib/supabase/admin";
import { VERSAO_DOS_TERMOS } from "@/lib/legal/versao-dos-termos";
import { welcomeSchema } from "@/lib/schemas/onboarding";
import { requireOnboardingCtx, patchOnboardingState, OnboardingError, type DadosDaOrgNoOnboarding } from "./_shared";

export type AcceptWelcomeResult =
  | { ok: true }
  | {
      ok: false;
      error: "auth_required" | "no_active_org" | "forbidden" | "invalid_input" | "db_error" | "pais_com_assinatura_viva";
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

  // O país escolhido aqui define a moeda da assinatura (Stripe em dólar para os Estados Unidos,
  // Asaas em real para o resto). Só a TROCA de verdade mexe em país e moeda (nulo e BR são o
  // mesmo), e ela passa pela mesma trava de Configurações › Empresa: empresa com assinatura viva,
  // período pago ou cobrança em aberto não troca de país. A gravação vai no MESMO UPDATE das
  // boas-vindas, sob a guarda `soNoWizard`: aba antiga não troca o país de empresa já configurada.
  const dadosDaOrg: DadosDaOrgNoOnboarding = { display_name: input.display_name, timezone: input.timezone };
  let paisTrocado: string | null = null;
  if (input.country) {
    const admin = createAdminClient();
    const { data: atual, error: erroDoPais } = await admin
      .from("organizations")
      .select("country")
      .eq("id", ctx.orgId)
      .maybeSingle();
    if (erroDoPais) return { ok: false, error: "db_error", details: erroDoPais.message };
    const paisAtual = (atual as { country?: string | null } | null)?.country ?? null;
    if (paisNormalizado(paisAtual) !== paisNormalizado(input.country)) {
      const recusa = await recusaDaTrocaDePais(admin, ctx.orgId, input.country);
      if (recusa && !recusa.ok) {
        return recusa.error === ERRO_PAIS_COM_ASSINATURA_VIVA
          ? { ok: false, error: "pais_com_assinatura_viva" }
          : { ok: false, error: "db_error", details: recusa.error };
      }
      paisTrocado = input.country;
      dadosDaOrg.country = input.country;
      const moeda = moedaDoPais(input.country);
      if (moeda) dadosDaOrg.currency = moeda;
    }
  }

  try {
    await patchOnboardingState(
      ctx.orgId,
      {
        welcome: {
          // B4: a data do aceite é SEMPRE a hora do servidor, ao lado da versão dos Termos. Nada que
          // venha do navegador (nem o campo opcional `accepted_terms_at` do schema) entra aqui.
          accepted_at: new Date().toISOString(),
          terms_version: VERSAO_DOS_TERMOS,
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
      terms_version: VERSAO_DOS_TERMOS,
      ...(paisTrocado ? { country: paisTrocado, currency: dadosDaOrg.currency ?? null } : {}),
    },
  });

  redirect("/onboarding");
}
