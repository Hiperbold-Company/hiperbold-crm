"use server";

/**
 * As respostas rápidas prontas do primeiro acesso. Quem cria é `criarRespostaPronta`, a mesma regra da
 * tela Respostas rápidas, com a sessão da pessoa (a RLS vale) e sempre compartilhadas com a empresa.
 */
import { randomUUID } from "node:crypto";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { convidarParaRespostas, resolverAtalhos } from "@/lib/onboarding/respostas-prontas";
import { apagarRespostaPronta, criarRespostaPronta, type DepsDasRespostas } from "@/lib/operacao/respostas-prontas";
import { createTemplateSchema } from "@/lib/schemas/templates";
import { createClient } from "@/lib/supabase/server";
import { loadOnboardingState, patchOnboardingState, requireOnboardingCtx } from "./_shared";

const entradaSchema = z
  .array(
    z.object({
      titulo: z.string().trim().min(1).max(80),
      texto: z.string().trim().min(1).max(4096),
      atalho: z.string().trim().max(41),
    }),
  )
  .min(1)
  .max(20);

export type AplicarRespostasResult =
  | { ok: true; criadas: number; semAtalho: number }
  | { ok: false; error: "invalid_input" | "write_failed" };

export async function aplicarRespostasProntas(input: z.infer<typeof entradaSchema>): Promise<AplicarRespostasResult> {
  const parsed = entradaSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_input" };

  try {
    const ctx = await requireOnboardingCtx();
    // Segundo clique ou outra aba: já foi. Criar de novo duplicaria a lista.
    const { state } = await loadOnboardingState(ctx.orgId);
    if (!convidarParaRespostas(state)) return { ok: true, criadas: 0, semAtalho: 0 };

    const supabase = await createClient();
    const { data: atuais, error } = await supabase
      .from("message_templates")
      .select("shortcut")
      .eq("organization_id", ctx.orgId)
      .not("shortcut", "is", null);
    if (error) throw new Error(error.message);

    const { itens, semAtalho } = resolverAtalhos(
      parsed.data,
      ((atuais ?? []) as Array<{ shortcut: string | null }>).map((l) => l.shortcut),
    );
    const deps: DepsDasRespostas = {
      supabase: supabase as never,
      organizationId: ctx.orgId,
      actor: { type: "user", id: ctx.userId, role: ctx.role },
      requestId: randomUUID(),
    };

    // Cada resposta nova nasce no topo da lista: de trás para a frente, a ordem da tela se mantém.
    const criadas: string[] = [];
    try {
      for (const item of [...itens].reverse()) {
        const linha = await criarRespostaPronta(
          deps,
          createTemplateSchema.parse({
            title: item.titulo,
            body: item.texto,
            ...(item.atalho ? { shortcut: item.atalho } : {}),
            shared: true,
          }),
          ctx.userId,
        );
        criadas.push(linha.id);
      }
      await patchOnboardingState(ctx.orgId, { respostas_prontas: { criadas: criadas.length } });
    } catch (erro) {
      // Falhou no meio: desfaz as que nasceram, senão "Tente de novo" criaria tudo em dobro.
      await Promise.allSettled(criadas.map((id) => apagarRespostaPronta(deps, id)));
      throw erro;
    }

    await audit({
      action: "onboarding.respostas_prontas_criadas",
      actorUserId: ctx.userId,
      organizationId: ctx.orgId,
      metadata: { criadas: criadas.length, sem_atalho: semAtalho },
    });
    return { ok: true, criadas: criadas.length, semAtalho };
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
