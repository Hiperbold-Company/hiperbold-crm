/**
 * GET /api/v1/ai/cases — lista os casos humanos da org (spec 15 §7, Wave 5).
 * Read-only via PostgREST (`createAdminClient`) — a escrita de estado do caso
 * mora em POST /api/v1/ai/cases/[id]/reply (pg.Pool do engine, ver ADR ali).
 *
 * A consulta em si vive em `lib/escalacao/chamados.ts`: a capacidade "ver os
 * chamados em aberto" do agente lê exatamente a mesma lista, e a tela e o agente
 * discordarem sobre o que está aberto seria o pior tipo de divergência.
 *
 * O que a tela e o agente NÃO compartilham é o alcance: `conversations` tem RLS
 * por atendente, e esta lista devolve nome e telefone do contato. Por isso o
 * conjunto de conversas visíveis é resolvido ANTES, com o cliente de SESSÃO — é
 * a policy do banco que responde, não uma cópia da regra aqui —, e a divergência
 * vai declarada no argumento `visiveisPara` (o agente passa `"todas"`).
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { conversasVisiveisDosCasos, listarChamados } from "@/lib/escalacao/chamados";
import { desfechoDoCaso, duracaoDoCaso } from "@/lib/escalacao/desfecho";
import { logger } from "@/lib/logger";
import { inicioDoMesNoFuso } from "@/lib/tempo/inicio-do-periodo";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  status: z.enum(["open", "resolved"]).default("open"),
});

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "agent_cases" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { org } = authz;

  const parsed = querySchema.safeParse(
    Object.fromEntries(new URL(req.url).searchParams.entries()),
  );
  if (!parsed.success) {
    return fail("validation_failed", t("Query inválida."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  try {
    // A ordem importa: o recorte é resolvido pelo cliente de SESSÃO (RLS
    // aplicada) ANTES da leitura privilegiada. Manager e admin seguem vendo
    // tudo porque é `fn_can_view_conversation` que decide — eles são org-wide
    // por desenho, e não há regra de papel repetida aqui para desatualizar.
    const visiveisPara = await conversasVisiveisDosCasos(await createClient(), org.orgId);
    const { chamados, abertos } = await listarChamados(createAdminClient(), org.orgId, {
      estado: parsed.data.status === "open" ? "abertos" : "fechados",
      visiveisPara,
    });
    const agora = new Date();
    const casos = chamados.map((c) => ({
      ...c,
      desfecho: desfechoDoCaso(c.status),
      duracao: duracaoDoCaso(c, agora),
    }));
    // KPI "Casos no mês": casos ABERTOS (opened_at) no mês corrente, no fuso da organização,
    // com o MESMO recorte de conversas da lista. Falha de contagem devolve `null` (a tela omite).
    let casosNoMes: number | null = null;
    if (visiveisPara.length === 0) {
      casosNoMes = 0;
    } else {
      try {
        const { count, error: erroDaContagem } = await createAdminClient()
          .from("agent_cases")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", org.orgId)
          .in("conversation_id", visiveisPara)
          .gte("opened_at", inicioDoMesNoFuso(agora, org.timezone).toISOString());
        if (erroDaContagem) {
          logger.warn("[ai/cases] falha ao contar os casos do mês", {
            requestId,
            organizationId: org.orgId,
            erro: erroDaContagem.message,
          });
        }
        casosNoMes = erroDaContagem ? null : (count ?? 0);
      } catch (erroDaContagem) {
        // O KPI é acessório: a lista não cai por causa dele.
        logger.warn("[ai/cases] falha ao contar os casos do mês", {
          requestId,
          organizationId: org.orgId,
          erro: erroDaContagem instanceof Error ? erroDaContagem.message : String(erroDaContagem),
        });
      }
    }
    // KPI "% que viraram venda": entre os casos do mês COM negócio ligado (lead_id), os que têm
    // o negócio em `won`. Dois counts head:true; falha = null (a tela omite), a lista não cai.
    let casosComNegocio: number | null = null;
    let casosGanhos: number | null = null;
    if (visiveisPara.length === 0) {
      casosComNegocio = 0;
      casosGanhos = 0;
    } else {
      try {
        const inicio = inicioDoMesNoFuso(agora, org.timezone).toISOString();
        const base = () =>
          createAdminClient()
            .from("agent_cases")
            .select("id, crm_leads!inner(status)", { count: "exact", head: true })
            .eq("organization_id", org.orgId)
            .in("conversation_id", visiveisPara)
            .gte("opened_at", inicio)
            .not("lead_id", "is", null);
        const [comNegocio, ganhos] = await Promise.all([base(), base().eq("crm_leads.status", "won")]);
        if (comNegocio.error || ganhos.error) {
          logger.warn("[ai/cases] falha ao contar casos que viraram venda", {
            requestId,
            organizationId: org.orgId,
            erro: (comNegocio.error ?? ganhos.error)?.message,
          });
        } else {
          casosComNegocio = comNegocio.count ?? 0;
          casosGanhos = ganhos.count ?? 0;
        }
      } catch (erroDoKpi) {
        logger.warn("[ai/cases] falha ao contar casos que viraram venda", {
          requestId,
          organizationId: org.orgId,
          erro: erroDoKpi instanceof Error ? erroDoKpi.message : String(erroDoKpi),
        });
      }
    }
    return ok(
      {
        cases: casos,
        open_count: abertos,
        cases_this_month: casosNoMes,
        cases_with_deal_this_month: casosComNegocio,
        cases_won_this_month: casosGanhos,
      },
      { requestId },
    );
  } catch (erro) {
    /**
     * O `catch` era NU, e a fila de casos ficava sem causa em lugar nenhum.
     *
     * Medido em 2026-09-18 na prova em tela: a tela mostrou "Nenhum caso
     * aberto" por 60 s seguidos enquanto o banco tinha o caso em
     * `awaiting_human` — o 500 daqui vira `data === undefined` no React Query,
     * e o componente não distingue "não há casos" de "não deu para saber".
     * Quem estava diagnosticando tinha o banco correto, a tela vazia e NADA
     * escrito entre os dois: o log do servidor não dizia uma palavra, porque
     * este `catch` descartava o erro antes de qualquer um vê-lo.
     *
     * A frase para quem lê a tela não muda (genérica de propósito: a causa é do
     * operador, não do atendente). O que muda é existir causa registrada — e é
     * a diferença entre "falhar fechado na ação, aberto na informação" e
     * simplesmente falhar.
     */
    logger.error("[ai/cases] falha ao listar os chamados", {
      requestId,
      organizationId: org.orgId,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t("Falha ao carregar os casos."), 500, { requestId });
  }
}
