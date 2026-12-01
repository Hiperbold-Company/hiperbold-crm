/**
 * O recorte do Faturamento por funil e por responsável do negócio, lido da
 * query de qualquer rota da tela (relatório, exportação, lançamentos, previsto).
 *
 * Uma só regra para todas, para o que a tela mostra bater com o recorte: Zod
 * uuid nos dois (inválido é 422) e, como em Métricas, só gerente para cima
 * escolhe OUTRA pessoa — abaixo disso o atendente só recorta por si mesmo (403).
 */
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { roleAtLeast } from "@/lib/auth/types";

const recorteSchema = z.object({
  pipeline_id: z.string().uuid("Funil inválido.").optional(),
  owner_user_id: z.string().uuid("Atendente inválido.").optional(),
});

export interface RecorteDoFaturamento {
  pipelineId: string | null;
  ownerUserId: string | null;
}

export function lerRecorte(
  url: URL,
  sessao: { userId: string; role: string },
  requestId: string,
): { ok: true; recorte: RecorteDoFaturamento } | { ok: false; response: Response } {
  const lido = recorteSchema.safeParse({
    pipeline_id: url.searchParams.get("pipeline_id") ?? undefined,
    owner_user_id: url.searchParams.get("owner_user_id") ?? undefined,
  });
  if (!lido.success) {
    return {
      ok: false,
      response: fail("validation_failed", lido.error.issues[0]?.message ?? "filtro inválido", 422, {
        requestId,
      }),
    };
  }
  const dono = lido.data.owner_user_id ?? null;
  if (dono && dono !== sessao.userId && !roleAtLeast(sessao.role, "manager")) {
    return {
      ok: false,
      response: fail("forbidden_role", "Só gerente ou admin filtra por outro atendente.", 403, {
        requestId,
      }),
    };
  }
  return { ok: true, recorte: { pipelineId: lido.data.pipeline_id ?? null, ownerUserId: dono } };
}
