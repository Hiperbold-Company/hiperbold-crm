/**
 * Os extras de cada linha da tela "Ações da IA" (/app/ai/skills, redesign v49):
 *
 * - **Agentes** (B2): skill não tem vínculo por agente — `loadSkills` carrega TODA skill
 *   ligada para TODO turno da organização, de qualquer agente. Então os agentes que usam
 *   uma ação ligada são os agentes publicados e não arquivados da organização; ação
 *   desligada não é usada por nenhum.
 * - **Usos no mês** (B4): turnos em que a skill casou de verdade (`skill_activations`,
 *   trigger `hard`), contados no banco (`fn_usos_de_skills_no_mes`, migration 1044) desde o
 *   início do mês no fuso da organização.
 * - **Ligada** (B5): nome presente em `ai_skills_desligadas` (migration 1043) = desligada.
 *
 * Um só montador para a página (SSR) e para o GET da rota: o primeiro paint e o refetch
 * mostram o mesmo número. Cada extra é acessório: falha vira `null` + `logger.warn` e a
 * lista principal segue (a tela mostra "—").
 */
import { logger } from "@/lib/logger";
import type { createAdminClient } from "@/lib/supabase/admin";
import { inicioDoMesNoFuso } from "@/lib/tempo/inicio-do-periodo";

type ClienteAdmin = ReturnType<typeof createAdminClient>;

export interface AgenteDaAcao {
  id: string;
  name: string;
}

export interface ExtrasDasAcoes {
  /** Agentes publicados e não arquivados; `null` quando a leitura falhou. */
  agentes: AgenteDaAcao[] | null;
  /** Usos no mês por nome de skill; `null` quando a contagem falhou. */
  usosNoMes: Map<string, number> | null;
  /** Nomes desligados na organização; `null` quando a leitura falhou. */
  desligadas: Set<string> | null;
}

export interface ExtrasDaLinha {
  /** Agentes que usam a ação. Desligada: lista vazia. Falha de leitura: `null`. */
  agentes: AgenteDaAcao[] | null;
  /** Usos no mês; `null` = não foi possível contar. */
  usos_no_mes: number | null;
  /** `null` = não foi possível ler o estado (a chave fica travada). */
  ligada: boolean | null;
}

export async function lerExtrasDasAcoes(
  admin: ClienteAdmin,
  orgId: string,
  fuso: string | null | undefined,
  agora: Date = new Date(),
): Promise<ExtrasDasAcoes> {
  const desde = inicioDoMesNoFuso(agora, fuso).toISOString();

  // Cada leitura dentro de uma função async: um erro SÍNCRONO do cliente também vira
  // rejeição do allSettled, e não derruba a lista.
  const [agentesR, usosR, desligadasR] = await Promise.allSettled([
    (async () =>
      admin
        .from("ai_agents")
        .select("id, name")
        .eq("organization_id", orgId)
        .not("published_version_id", "is", null)
        .is("archived_at", null)
        .order("name", { ascending: true }))(),
    (async () => admin.rpc("fn_usos_de_skills_no_mes", { p_org: orgId, p_desde: desde }))(),
    (async () => admin.from("ai_skills_desligadas").select("skill_name").eq("organization_id", orgId))(),
  ]);

  let agentes: AgenteDaAcao[] | null = null;
  if (agentesR.status === "fulfilled" && !agentesR.value.error) {
    agentes = ((agentesR.value.data ?? []) as AgenteDaAcao[]).map((a) => ({ id: a.id, name: a.name }));
  } else {
    logger.warn("[ai/skills] não consegui ler os agentes das ações", {
      orgId,
      erro: motivo(agentesR),
    });
  }

  let usosNoMes: Map<string, number> | null = null;
  if (usosR.status === "fulfilled" && !usosR.value.error) {
    usosNoMes = new Map();
    for (const l of (usosR.value.data ?? []) as Array<{ skill_name: string; usos: number | string }>) {
      usosNoMes.set(l.skill_name, Number(l.usos));
    }
  } else {
    logger.warn("[ai/skills] não consegui contar os usos das ações no mês", {
      orgId,
      erro: motivo(usosR),
    });
  }

  let desligadas: Set<string> | null = null;
  if (desligadasR.status === "fulfilled" && !desligadasR.value.error) {
    desligadas = new Set(
      ((desligadasR.value.data ?? []) as Array<{ skill_name: string }>).map((l) => l.skill_name),
    );
  } else {
    logger.warn("[ai/skills] não consegui ler as ações desligadas", {
      orgId,
      erro: motivo(desligadasR),
    });
  }

  return { agentes, usosNoMes, desligadas };
}

/** Os extras de UMA linha, a partir do que `lerExtrasDasAcoes` leu. */
export function extrasDaLinha(extras: ExtrasDasAcoes, nome: string): ExtrasDaLinha {
  const ligada = extras.desligadas === null ? null : !extras.desligadas.has(nome);
  return {
    ligada,
    agentes: ligada === false ? [] : extras.agentes,
    usos_no_mes: extras.usosNoMes === null ? null : (extras.usosNoMes.get(nome) ?? 0),
  };
}

function motivo(r: PromiseSettledResult<{ error: { message: string } | null }>): string {
  if (r.status === "rejected") return r.reason instanceof Error ? r.reason.message : String(r.reason);
  return r.value.error?.message ?? "desconhecido";
}
