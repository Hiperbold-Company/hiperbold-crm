/**
 * O relatório do faturamento.
 *
 * ⚠️ A ROTA NÃO SOMA NADA. Quem agrega é `fn_relatorio_financeiro`, no banco, e a
 * razão está escrita no cabeçalho da migration 0244: o PostgREST corta em 1000
 * linhas sem avisar, e somar aqui devolveria um número menor que o verdadeiro,
 * com cara de certo. Nesta mesma base a primeira medição do saldo deu
 * R$ 141.436,00 em vez de R$ 641.103,60.
 *
 * Se um dia alguém quiser "só mais um total", ele entra na função — não num
 * `reduce` deste arquivo.
 *
 * A função é INVOKER, então a RLS continua decidindo o que cada pessoa vê; esta
 * rota resolve a organização do lado confiável (a sessão) e nunca do corpo.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail, falhaInterna } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { roleAtLeast } from "@/lib/auth/types";
import { fusoDaOrganizacao } from "@/lib/propostas/data-no-fuso";
import { mesAteHoje } from "@/lib/relatorios/mes-da-empresa";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Quantos dias um período pode cobrir. */
const JANELA_MAXIMA_DIAS = 400;

const periodoSchema = z.object({
  de: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inicial inválida."),
  ate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data final inválida."),
  // Recorte opcional: funil e responsável do NEGÓCIO ao qual a comanda está
  // ligada. Ausente = o relatório inteiro, igual ao de antes.
  pipeline_id: z.string().uuid("Funil inválido.").optional(),
  owner_user_id: z.string().uuid("Atendente inválido.").optional(),
});

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "reports" });
  if (!authz.ok) return authz.response;

  const url = new URL(req.url);
  const supabase = await createClient();
  // Sem datas na chamada, o mês é o da empresa (o mesmo que a função do banco conta).
  const padrao =
    url.searchParams.get("de") && url.searchParams.get("ate")
      ? null
      : mesAteHoje(await fusoDaOrganizacao(supabase, authz.org.orgId));

  const lido = periodoSchema.safeParse({
    de: url.searchParams.get("de") ?? padrao?.de,
    ate: url.searchParams.get("ate") ?? padrao?.ate,
    pipeline_id: url.searchParams.get("pipeline_id") ?? undefined,
    owner_user_id: url.searchParams.get("owner_user_id") ?? undefined,
  });
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "período inválido", 422, {
      requestId,
    });
  }
  if (lido.data.de > lido.data.ate) {
    // Invertido devolveria zero em tudo, e zero lê como "não faturamos nada" —
    // a resposta errada mais convincente que este relatório pode dar.
    return fail("validation_failed", "A data inicial é depois da final.", 422, { requestId });
  }

  // Como em Métricas, só gerente para cima escolhe OUTRA pessoa; abaixo disso
  // o atendente só pode recortar por si mesmo.
  if (
    lido.data.owner_user_id &&
    lido.data.owner_user_id !== authz.user.id &&
    !roleAtLeast(authz.org.role, "manager")
  ) {
    return fail("forbidden_role", "Só gerente ou admin filtra por outro atendente.", 403, {
      requestId,
    });
  }

  const dias =
    (Date.parse(lido.data.ate) - Date.parse(lido.data.de)) / 86_400_000;
  if (dias > JANELA_MAXIMA_DIAS) {
    return fail("validation_failed", "O período não pode passar de 400 dias.", 422, { requestId });
  }

  const { data, error } = await supabase.rpc("fn_relatorio_financeiro", {
    p_org: authz.org.orgId,
    p_de: lido.data.de,
    p_ate: lido.data.ate,
    p_pipeline: lido.data.pipeline_id ?? null,
    p_owner: lido.data.owner_user_id ?? null,
  });

  if (error) return falhaInterna("internal_error", error, { requestId });

  return ok(data, { requestId });
}
