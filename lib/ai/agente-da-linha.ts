/**
 * O nome do agente de cada linha, para a coluna "Agente" de Memória e Sugestões da IA.
 *
 * É leitura ACESSÓRIA: qualquer falha (coluna ainda não migrada, erro de rede) devolve o padrão vazio e um
 * `logger.warn`, e a tela mostra "—". Nunca derruba a lista principal. Toda consulta filtra a organização
 * (o cliente pode ser admin, que ignora RLS).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

/** Nome dos agentes pelos ids (já filtrado pela organização). Lança em erro: quem chama decide o fallback. */
export async function nomesDosAgentes(
  db: SupabaseClient,
  organizationId: string,
  ids: string[],
): Promise<Map<string, string>> {
  const nomes = new Map<string, string>();
  const distintos = [...new Set(ids)];
  if (distintos.length === 0) return nomes;
  const { data, error } = await db
    .from("ai_agents")
    .select("id, name")
    .eq("organization_id", organizationId)
    .in("id", distintos);
  if (error) throw error;
  for (const a of (data ?? []) as Array<{ id: string; name: string }>) nomes.set(a.id, a.name);
  return nomes;
}

/**
 * Acrescenta `agent_id`/`agent_name` às entradas da memória. `agent_name` é `null` quando a linha não tem
 * agente (pessoa, flywheel, anterior à 1035) ou quando a leitura falhou.
 */
export async function comAgenteDaMemoria<T extends { id: string }>(
  db: SupabaseClient,
  organizationId: string,
  entradas: T[],
): Promise<Array<T & { agent_id: string | null; agent_name: string | null }>> {
  const vazio = entradas.map((e) => ({ ...e, agent_id: null, agent_name: null }));
  if (entradas.length === 0) return vazio;
  try {
    const { data, error } = await db
      .from("org_memory_entries")
      .select("id, agent_id")
      .eq("organization_id", organizationId)
      .not("agent_id", "is", null);
    if (error) throw error;
    const agenteDe = new Map(
      ((data ?? []) as Array<{ id: string; agent_id: string }>).map((r) => [r.id, r.agent_id]),
    );
    const nomes = await nomesDosAgentes(db, organizationId, [...agenteDe.values()]);
    return entradas.map((e) => {
      const agentId = agenteDe.get(e.id) ?? null;
      return { ...e, agent_id: agentId, agent_name: agentId ? (nomes.get(agentId) ?? null) : null };
    });
  } catch (err) {
    logger.warn("agente das memorias nao lido", { err: String(err) });
    return vazio;
  }
}
