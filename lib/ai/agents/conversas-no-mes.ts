import type { SupabaseClient } from "@supabase/supabase-js";

import { inicioDoMesNoFuso } from "@/lib/tempo/inicio-do-periodo";

const TAMANHO_DA_PAGINA = 1000;
/** Teto de páginas lidas: o contador nunca trava a lista; passou disso, o número sai como `null`. */
const TETO_DE_PAGINAS = 50;

/**
 * Conversas DISTINTAS atendidas no mês corrente (no fuso da organização), por agente.
 *
 * Fonte: `ai_agent_runs` (`agent_id`, `conversation_id`, `started_at`). Execução de teste
 * (`is_dry_run`) não é atendimento e fica de fora. O client é o ADMIN (service role), então o
 * filtro por `organization_id` é manual e obrigatório — a organização vem da sessão, nunca do corpo.
 * Uma consulta (paginada) para todos os agentes da lista, sem N+1; a contagem de distintos é feita
 * aqui porque o PostgREST não tem `count(distinct)`.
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

  const distintas = new Map<string, Set<string>>();
  for (let pagina = 0; pagina < TETO_DE_PAGINAS; pagina += 1) {
    const { data, error } = await admin
      .from("ai_agent_runs")
      .select("agent_id, conversation_id")
      .eq("organization_id", organizationId)
      .in("agent_id", agentIds)
      .eq("is_dry_run", false)
      .not("conversation_id", "is", null)
      .gte("started_at", desde.toISOString())
      .order("started_at", { ascending: true })
      .order("id", { ascending: true })
      .range(pagina * TAMANHO_DA_PAGINA, (pagina + 1) * TAMANHO_DA_PAGINA - 1);
    if (error) return null;
    const linhas = (data ?? []) as Array<{ agent_id: string; conversation_id: string | null }>;
    for (const l of linhas) {
      if (!l.conversation_id) continue;
      const conjunto = distintas.get(l.agent_id) ?? new Set<string>();
      conjunto.add(l.conversation_id);
      distintas.set(l.agent_id, conjunto);
    }
    if (linhas.length < TAMANHO_DA_PAGINA) {
      for (const [id, conjunto] of distintas) contagem.set(id, conjunto.size);
      return contagem;
    }
  }
  return null;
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
