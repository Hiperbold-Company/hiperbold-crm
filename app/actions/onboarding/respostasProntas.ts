"use server";

/**
 * As respostas rápidas prontas do primeiro acesso. Quem cria é `criarRespostaPronta`, a mesma regra da
 * tela Respostas rápidas, com a sessão da pessoa (a RLS vale) e sempre compartilhadas com a empresa.
 */
import { randomUUID } from "node:crypto";
import { unstable_rethrow } from "next/navigation";

import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { convidarParaRespostas } from "@/lib/onboarding/respostas-prontas";
import type { DepsDasRespostas } from "@/lib/operacao/respostas-prontas";
import {
  criarRespostasEmLote,
  respostasEscolhidasSchema,
  type AplicarRespostasResult,
  type RespostasEscolhidas,
} from "@/lib/operacao/respostas-prontas-em-lote";
import { createClient } from "@/lib/supabase/server";
import { loadOnboardingState, patchOnboardingState, requireOnboardingCtx } from "./_shared";

export async function aplicarRespostasProntas(input: RespostasEscolhidas): Promise<AplicarRespostasResult> {
  const parsed = respostasEscolhidasSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_input" };

  try {
    const ctx = await requireOnboardingCtx();
    // Segundo clique ou outra aba: já foi. Criar de novo duplicaria a lista.
    const { state } = await loadOnboardingState(ctx.orgId);
    if (!convidarParaRespostas(state)) return { ok: true, criadas: 0, semAtalho: 0 };

    const deps: DepsDasRespostas = {
      supabase: (await createClient()) as never,
      organizationId: ctx.orgId,
      actor: { type: "user", id: ctx.userId, role: ctx.role },
      requestId: randomUUID(),
    };
    const { criadas, semAtalho } = await criarRespostasEmLote(deps, parsed.data, ctx.userId, (n) =>
      patchOnboardingState(ctx.orgId, { respostas_prontas: { criadas: n } }),
    );

    await audit({
      action: "onboarding.respostas_prontas_criadas",
      actorUserId: ctx.userId,
      organizationId: ctx.orgId,
      metadata: { criadas, sem_atalho: semAtalho },
    });
    return { ok: true, criadas, semAtalho };
  } catch (erro) {
    // Empresa suspensa redireciona de dentro da guarda: não virar "tente de novo".
    unstable_rethrow(erro);
    logger.error("[onboarding] respostas prontas não criadas", {
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return { ok: false, error: "write_failed" };
  }
}

export async function dispensarRespostasProntas(): Promise<{ ok: boolean }> {
  try {
    const ctx = await requireOnboardingCtx();
    await patchOnboardingState(ctx.orgId, { respostas_prontas: { skipped: true } });
    await audit({
      action: "onboarding.respostas_prontas_dispensadas",
      actorUserId: ctx.userId,
      organizationId: ctx.orgId,
    });
    return { ok: true };
  } catch (erro) {
    // Empresa suspensa redireciona de dentro da guarda: não virar "tente de novo".
    unstable_rethrow(erro);
    logger.error("[onboarding] dispensa das respostas prontas não gravada", {
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return { ok: false };
  }
}
