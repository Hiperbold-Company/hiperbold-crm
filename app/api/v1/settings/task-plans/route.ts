/**
 * GET   /api/v1/settings/task-plans — os planos de tarefa da organização.
 * PATCH /api/v1/settings/task-plans — grava (manager+).
 *
 * Mesma forma da rota de campanhas (`settings/campanhas`): merge NÃO destrutivo
 * do jsonb `organizations.settings`, preservando as demais chaves. Sobrescrever
 * o objeto inteiro apagaria `campanhas`, `routing` e o resto — e o estrago só
 * apareceria na próxima vez que alguém precisasse deles.
 *
 * O PATCH valida com o `planosSchema` de `lib/tarefas/plano.ts` — o MESMO que a
 * leitura do motor usa. Sem esta porta, criar um plano exigia editar o banco à
 * mão; com ela, o que a tela grava é exatamente o que `apply_task_plan` aplica.
 *
 * O GET devolve os planos VÁLIDOS (`lePlanosDoSettings`): é o que o motor
 * enxerga e o que o editor de regras oferece. Um item torto não é aplicável hoje
 * — ele já não estava em nenhum seletor, e o próximo salvamento o normaliza.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, falhaInterna, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { portaDaAplicacao } from "@/lib/db";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { contarNegociosRodando, lePlanosDoSettings, planosSchema } from "@/lib/tarefas/plano";

export const dynamic = "force-dynamic";

type LinhaDeOrganizacao = { settings?: unknown } | null;

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "task_plans" });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", authz.org.orgId)
    .maybeSingle();
  if (error) return falhaInterna("internal_error", error, { requestId });

  // "Rodando em" é acessório: se a contagem falhar a lista de planos segue (null).
  let rodandoEm: Record<string, number> | null = null;
  try {
    rodandoEm = await contarNegociosRodando(portaDaAplicacao(), authz.org.orgId);
  } catch (err) {
    logger.warn("task_plans_rodando_em_failed", {
      requestId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return ok(
    { planos: lePlanosDoSettings((data as LinhaDeOrganizacao)?.settings), rodando_em: rodandoEm },
    { requestId },
  );
}

export async function PATCH(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "task_plans" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const corpo = await req.json().catch(() => null);
  const parsed = planosSchema.safeParse(
    corpo && typeof corpo === "object" && !Array.isArray(corpo)
      ? (corpo as { planos?: unknown }).planos
      : undefined,
  );
  if (!parsed.success) {
    return fail("validation_failed", t("Dados inválidos."), 422, {
      requestId,
      // `flatten().fieldErrors` desta rota é array (o schema raiz é uma lista),
      // então o caminho vira string: "0.titulo" → "o item 0, campo titulo".
      details: Object.fromEntries(
        parsed.error.issues.map((problema) => [
          problema.path.map(String).join(".") || "raiz",
          problema.message,
        ]),
      ),
    });
  }

  const admin = createAdminClient();

  // O funil do plano tem de ser DESTA organização: o uuid vem do body, e um funil
  // de outra empresa gravado aqui nunca casaria (plano morto) e vazaria a existência dele.
  const funis = [...new Set(parsed.data.flatMap((p) => (p.pipeline_id ? [p.pipeline_id] : [])))];
  if (funis.length > 0) {
    const { data: doTenant, error: erroFunis } = await admin
      .from("crm_pipelines")
      .select("id")
      .eq("organization_id", authz.org.orgId)
      .in("id", funis);
    if (erroFunis) return falhaInterna("internal_error", erroFunis, { requestId });
    const conhecidos = new Set(((doTenant ?? []) as Array<{ id: string }>).map((f) => f.id));
    const alheio = funis.find((id) => !conhecidos.has(id));
    if (alheio) {
      return fail("validation_failed", t("Funil não encontrado."), 422, {
        requestId,
        details: { pipeline_id: t("Funil não encontrado.") },
      });
    }
  }

  const { data: atual, error: erroLeitura } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", authz.org.orgId)
    .maybeSingle();
  if (erroLeitura) return falhaInterna("internal_error", erroLeitura, { requestId });

  const settings = ((atual as { settings?: Record<string, unknown> } | null)?.settings ??
    {}) as Record<string, unknown>;
  const { error } = await admin
    .from("organizations")
    .update({ settings: { ...settings, task_plans: parsed.data } })
    .eq("id", authz.org.orgId);
  if (error) return falhaInterna("internal_error", error, { requestId });

  void audit({
    action: "task_plans.settings_updated",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "organization",
    resourceId: authz.org.orgId,
    requestId,
    metadata: {
      planos: parsed.data.length,
      desligados: parsed.data.filter((p) => p.ativo === false).length,
      por_funil: parsed.data.filter((p) => p.pipeline_id).length,
    } as unknown as Record<string, unknown>,
  });

  return ok({ planos: parsed.data }, { requestId });
}
