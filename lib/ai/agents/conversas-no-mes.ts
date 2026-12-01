import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { inicioDoMesNoFuso } from "@/lib/tempo/inicio-do-periodo";

/**
 * Conversas DISTINTAS atendidas no mês corrente (no fuso da organização), por agente.
 *
 * Fonte: `ai_agent_runs` (`agent_id`, `conversation_id`, `started_at`). Execução de teste
 * (`is_dry_run`) não é atendimento e fica de fora. O client é o ADMIN (service role), então o
 * filtro por `organization_id` é manual e obrigatório — a organização vem da sessão, nunca do corpo.
 * Uma chamada à RPC `fn_conversas_no_mes_por_agente` (migration 1037) agrega no banco com
 * `count(distinct conversation_id)`: sem N+1, sem paginar e sem o teto de 1000 linhas do PostgREST.
 * A RPC é `security definer` só para `service_role` e filtra `p_org` no corpo.
 *
 * Falha de leitura devolve `null` (a tela omite o número) e nunca derruba a lista.
 */
export async function contarConversasNoMesPorAgente(
  admin: SupabaseClient,
  organizationId: string,
  agentIds: string[],
  agora: Date = new Date(),
): Promise<Map<string, number> | null> {
  const contagem = new Map<string, number>(agentIds.map((id) => [id, 0]));
  if (agentIds.length === 0) return contagem;

  const { data: org, error: erroDoFuso } = await admin
    .from("organizations")
    .select("timezone")
    .eq("id", organizationId)
    .maybeSingle();
  if (erroDoFuso) return null;
  const desde = inicioDoMesNoFuso(agora, (org as { timezone?: string | null } | null)?.timezone ?? null);

  const { data, error } = await admin.rpc("fn_conversas_no_mes_por_agente", {
    p_org: organizationId,
    p_desde: desde.toISOString(),
  });
  if (error) {
    logger.warn("[agentes] falha ao contar conversas no mês", { organizationId, erro: error.message });
    return null;
  }
  for (const l of (data ?? []) as Array<{ agent_id: string; conversas: number | string }>) {
    // Só os agentes da lista: a RPC devolve todos os da organização.
    if (contagem.has(l.agent_id)) contagem.set(l.agent_id, Number(l.conversas));
  }
  return contagem;
}

/** Acrescenta `conversas_no_mes` (número, ou `null` se a leitura falhou) a cada agente da lista. */
export async function comConversasNoMes<T extends { id: string }>(
  admin: SupabaseClient,
  organizationId: string,
  agentes: T[],
): Promise<Array<T & { conversas_no_mes: number | null }>> {
  // O número é acessório: uma exceção na contagem não derruba a lista de agentes.
  let mapa: Awaited<ReturnType<typeof contarConversasNoMesPorAgente>> = null;
  try {
    mapa = await contarConversasNoMesPorAgente(
      admin,
      organizationId,
      agentes.map((a) => a.id),
    );
  } catch {
    mapa = null;
  }
  return agentes.map((a) => ({ ...a, conversas_no_mes: mapa ? (mapa.get(a.id) ?? 0) : null }));
}
