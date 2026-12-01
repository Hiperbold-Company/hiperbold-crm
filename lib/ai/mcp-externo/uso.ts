/**
 * Uso das ferramentas MCP externas, para a tela "Ferramentas externas da IA":
 * quais agentes têm cada ferramenta marcada e quando foi a última chamada.
 *
 * Acessório: nenhuma falha daqui derruba a listagem. Consulta que falha vira
 * `null` na ferramenta (a tela mostra "—") e um `logger.warn`.
 *
 * Sem migration: a última chamada sai de `ai_agent_runs.tool_calls`, que guarda
 * `[{ step, tool_calls: [{ tool_name, ... }] }]` e o `tool_name` é o id
 * `mcp_<apelido>__<nome>`. Uma só RPC (`fn_ultima_chamada_por_ferramenta`,
 * migration 1042) agrega no banco, limitada a JANELA_DIAS; nunca soma linhas em
 * TypeScript. Execução de teste (`is_dry_run`) não conta.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import type { ConexaoPublica } from "./tipos";

const JANELA_DIAS = 90;
const AGENTES_POR_PAGINA = 1000;
const VERSOES_POR_LOTE = 100;

type Agente = { id: string; nome: string };

/** id da ferramenta (`mcp_...`) → agentes da versão publicada que a têm marcada. */
async function agentesPorFerramenta(
  admin: SupabaseClient,
  organizationId: string,
): Promise<Map<string, Agente[]> | null> {
  const { data: agentes, error } = await admin
    .from("ai_agents")
    .select("id, name, published_version_id")
    .eq("organization_id", organizationId)
    .is("archived_at", null)
    .not("published_version_id", "is", null)
    .limit(AGENTES_POR_PAGINA);
  if (error) {
    logger.warn("mcp_uso_agentes_falhou", { motivo: error.message });
    return null;
  }

  const porVersao = new Map<string, Agente>();
  for (const a of (agentes ?? []) as Array<{ id: string; name: string; published_version_id: string }>) {
    porVersao.set(a.published_version_id, { id: a.id, nome: a.name });
  }
  const versoes = [...porVersao.keys()];
  const mapa = new Map<string, Agente[]>();

  for (let i = 0; i < versoes.length; i += VERSOES_POR_LOTE) {
    const lote = versoes.slice(i, i + VERSOES_POR_LOTE);
    const { data, error: erroVersoes } = await admin
      .from("ai_agent_versions")
      .select("id, tool_ids, operator_tool_ids")
      .eq("organization_id", organizationId)
      .in("id", lote);
    if (erroVersoes) {
      logger.warn("mcp_uso_versoes_falhou", { motivo: erroVersoes.message });
      return null;
    }
    for (const v of (data ?? []) as Array<{
      id: string;
      tool_ids: string[] | null;
      operator_tool_ids: string[] | null;
    }>) {
      const agente = porVersao.get(v.id);
      if (!agente) continue;
      const ids = new Set([...(v.tool_ids ?? []), ...(v.operator_tool_ids ?? [])]);
      for (const id of ids) {
        const lista = mapa.get(id) ?? [];
        lista.push(agente);
        mapa.set(id, lista);
      }
    }
  }
  return mapa;
}

/** tool_name (`mcp_...`) → início da execução real mais recente que o chamou. `null` = a consulta falhou. */
async function ultimasChamadas(
  admin: SupabaseClient,
  organizationId: string,
  desde: string,
): Promise<Map<string, string> | null> {
  try {
    const { data, error } = await admin.rpc("fn_ultima_chamada_por_ferramenta", {
      p_org: organizationId,
      p_desde: desde,
    });
    if (error) {
      logger.warn("mcp_uso_ultima_chamada_falhou", { motivo: error.message });
      return null;
    }
    const mapa = new Map<string, string>();
    for (const l of (data ?? []) as Array<{ tool_name: string; ultima: string }>) mapa.set(l.tool_name, l.ultima);
    return mapa;
  } catch (err) {
    logger.warn("mcp_uso_ultima_chamada_falhou", { motivo: err instanceof Error ? err.message : "desconhecido" });
    return null;
  }
}

/** Devolve as conexões com `agentes` e `ultima_chamada` em cada ferramenta. Nunca lança. */
export async function anexarUso(
  admin: SupabaseClient,
  organizationId: string,
  conexoes: ConexaoPublica[],
): Promise<ConexaoPublica[]> {
  try {
    const ids = conexoes.flatMap((c) => c.ferramentas.map((f) => f.id).filter((id): id is string => !!id));
    if (ids.length === 0) return conexoes;

    const desde = new Date(Date.now() - JANELA_DIAS * 24 * 60 * 60 * 1000).toISOString();
    const [agentes, chamadas] = await Promise.all([
      agentesPorFerramenta(admin, organizationId),
      ultimasChamadas(admin, organizationId, desde),
    ]);

    return conexoes.map((c) => ({
      ...c,
      ferramentas: c.ferramentas.map((f) => {
        if (!f.id) return f;
        return {
          ...f,
          agentes: agentes ? (agentes.get(f.id) ?? []) : null,
          ultima_chamada: chamadas?.get(f.id) ?? null,
        };
      }),
    }));
  } catch (err) {
    logger.warn("mcp_uso_falhou", { motivo: err instanceof Error ? err.message : "desconhecido" });
    return conexoes;
  }
}
