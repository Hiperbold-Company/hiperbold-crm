/**
 * GET /api/v1/reports/financeiro/receita-mensal — a série MENSAL de receita ganha
 * (últimos 12 meses) e a meta de receita de cada mês, para o gráfico do Faturamento.
 *
 * ⚠️ A ROTA NÃO SOMA NADA: quem agrega é `fn_receita_ganha_mensal` (migration 1029),
 * no banco — somar linhas aqui bateria no teto de 1000 do PostgREST. Receita ganha
 * = `value_cents` dos negócios `won` com `closed_at` no mês, na moeda da organização
 * (a mesma régua de "vendido único" de Métricas).
 *
 * Segue o recorte de funil e responsável da tela (`lerRecorte`); com recorte a meta
 * sai nula, porque a meta é da empresa inteira. INVOKER: a RLS decide o que cada
 * pessoa vê; a organização vem da sessão, nunca da query. Leitura: sem audit.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { falhaInterna, fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { lerRecorte } from "@/lib/faturamento/recorte";
import {
  completarSerieMensal,
  fusoValido,
  primeiroDiaDoMesNoFuso,
} from "@/lib/metas/receita";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const MESES = 12;
const FUSO_PADRAO = "America/Sao_Paulo";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "reports" });
  if (!authz.ok) return authz.response;

  const url = new URL(req.url);
  const recorte = lerRecorte(url, { userId: authz.user.id, role: authz.org.role }, requestId);
  if (!recorte.ok) return recorte.response;

  const tz = url.searchParams.get("tz") ?? FUSO_PADRAO;
  if (!fusoValido(tz)) {
    return fail("validation_failed", "Fuso horário inválido.", 422, { requestId });
  }
  const mesFim = primeiroDiaDoMesNoFuso(new Date(), tz);

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("fn_receita_ganha_mensal", {
      p_org: authz.org.orgId,
      p_mes_fim: mesFim,
      p_meses: MESES,
      p_tz: tz,
      p_pipeline: recorte.recorte.pipelineId ?? undefined,
      p_owner: recorte.recorte.ownerUserId ?? undefined,
    });
    if (error) return falhaInterna("internal_error", error, { requestId });

    const linhas = (data ?? []) as Array<{
      mes: string;
      receita_cents: number | string | null;
      meta_cents: number | string | null;
      currency: string;
    }>;
    const meses = completarSerieMensal(linhas, mesFim, MESES);
    return ok(
      {
        moeda: linhas[0]?.currency ?? authz.org.currency ?? "BRL",
        meses,
        tem_meta: meses.some((m) => m.meta_cents !== null),
      },
      { requestId },
    );
  } catch (e) {
    return falhaInterna("internal_error", e, { requestId });
  }
}
