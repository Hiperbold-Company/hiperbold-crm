"use server";

import { randomUUID } from "node:crypto";
import { unstable_rethrow } from "next/navigation";

import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { roleAtLeast } from "@/lib/auth/types";
import { supportWriteError } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { listarRespostasProntas, type DepsDasRespostas } from "@/lib/operacao/respostas-prontas";
import {
  criarRespostasEmLote,
  respostasEscolhidasSchema,
  type AplicarRespostasResult,
  type RespostasEscolhidas,
} from "@/lib/operacao/respostas-prontas-em-lote";
import { createClient } from "@/lib/supabase/server";

/**
 * As respostas prontas pela tela Respostas rápidas vazia. Mesma régua de criar uma compartilhada ali:
 * gerente ou administrador, sem suporte temporário nem segundo fator pendente. Só com a lista vazia:
 * segundo clique ou outra aba não duplica. Cada resposta criada audita `template.created`.
 */
export async function criarRespostasProntas(
  input: RespostasEscolhidas,
): Promise<AplicarRespostasResult | { ok: false; error: "forbidden" }> {
  const parsed = respostasEscolhidasSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_input" };
  try {
    const user = await loadAuthUser();
    if (!user || supportWriteError(user.support)) return { ok: false, error: "forbidden" };
    const org = await resolveActiveOrg(user);
    if (!org || !roleAtLeast(org.role, "manager") || (await mfaEmDivida())) return { ok: false, error: "forbidden" };

    const deps: DepsDasRespostas = {
      supabase: (await createClient()) as never,
      organizationId: org.orgId,
      actor: { type: "user", id: user.id, role: org.role },
      requestId: randomUUID(),
    };
    if ((await listarRespostasProntas(deps)).length > 0) return { ok: true, criadas: 0, semAtalho: 0 };
    return { ok: true, ...(await criarRespostasEmLote(deps, parsed.data, user.id)) };
  } catch (erro) {
    unstable_rethrow(erro);
    logger.error("[respostas rápidas] respostas prontas não criadas", {
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return { ok: false, error: "write_failed" };
  }
}
