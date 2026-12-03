/**
 * QUANTO AS FERRAMENTAS DA IA SÃO USADAS (Leva 4, migration 1050), lido do traço do turno
 * (`agent_turn_traces.ferramentas`, uma entrada por chamada: nome, estado, erro, duração).
 *
 * "Uso" = chamada feita pelo agente, com qualquer desfecho (ok, falhou, bloqueada) — não só as
 * aprovadas. Só turno real: prévia e Testar ficam de fora (o filtro mora nas funções SQL).
 *
 * Quem grava o traço é o turno de conversa do motor (`lib/agent-engine/agent/inbound-turn.ts`,
 * com a chave = nome do catálogo). O turno do Operador (`operator-turn.ts`) e o runtime antigo
 * (`lib/ai/runtime/agent.ts`, fora do caminho quente) não gravam traço, então chamadas feitas
 * por eles não entram na conta.
 */
import { logger } from "@/lib/logger";
import type { createAdminClient } from "@/lib/supabase/admin";
import { inicioDoMesNoFuso } from "@/lib/tempo/inicio-do-periodo";

type ClienteAdmin = ReturnType<typeof createAdminClient>;

/** Até onde "Últimas execuções" olha para trás. Limita a varredura (o jsonb não tem índice). */
export const JANELA_DAS_ULTIMAS_EXECUCOES_DIAS = 90;

/** Quantas execuções o painel mostra. */
export const QUANTAS_ULTIMAS_EXECUCOES = 5;

export type EstadoDaExecucao = "ok" | "falhou" | "bloqueada";

export interface ExecucaoDaFerramenta {
  executada_em: string;
  /** `null` quando o agente foi apagado ou o traço não o registrou. */
  agente: { id: string; name: string | null } | null;
  /** `null` = estado que o traço não reconhece. */
  estado: EstadoDaExecucao | null;
  /**
   * A conversa do turno (migration 1073), para o painel abrir. `null` quando a conversa foi
   * apagada, é de outra organização (o join exige a mesma) ou o banco ainda não tem a 1073.
   * `contato` é só o nome de exibição; nada de telefone nem dos argumentos da ferramenta.
   */
  conversa: { id: string; contato: string | null } | null;
}

/**
 * Usos no mês corrente (fuso da organização) por nome de ferramenta. Falha vira `null` +
 * `logger.warn`: a tela mostra "—" e a lista segue.
 */
export async function lerUsosDeFerramentasNoMes(
  admin: ClienteAdmin,
  orgId: string,
  fuso: string | null | undefined,
  agora: Date = new Date(),
): Promise<Map<string, number> | null> {
  const desde = inicioDoMesNoFuso(agora, fuso).toISOString();
  try {
    const { data, error } = await admin.rpc("fn_usos_de_ferramentas_no_mes", { p_org: orgId, p_desde: desde });
    if (error) throw new Error(error.message);
    const usos = new Map<string, number>();
    for (const l of (data ?? []) as Array<{ tool_name: string; usos: number | string }>) {
      usos.set(l.tool_name, Number(l.usos));
    }
    return usos;
  } catch (err) {
    logger.warn("[ai/ferramentas] não consegui contar os usos das ferramentas no mês", {
      orgId,
      erro: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

const ESTADOS: ReadonlySet<string> = new Set(["ok", "falhou", "bloqueada"]);

type LinhaDaExecucao = {
  executada_em: string;
  agent_id: string | null;
  agent_name: string | null;
  estado: string | null;
  conversation_id?: string | null;
  contact_name?: string | null;
};

/** Banco sem a 1073 (clone que ainda não atualizou): o PostgREST não acha a função. */
function funcaoAusente(error: { code?: string; message: string }): boolean {
  return error.code === "PGRST202" || /could not find the function/i.test(error.message);
}

/**
 * As execuções mais recentes de UMA ferramenta nesta organização, com a conversa de cada uma
 * (`fn_execucoes_recentes_de_ferramenta`, 1073). Sem a 1073 no banco, cai na função da 1050 e a
 * conversa vem `null`. Erro de leitura sobe.
 */
export async function lerUltimasExecucoes(
  admin: ClienteAdmin,
  orgId: string,
  nome: string,
  agora: Date = new Date(),
): Promise<ExecucaoDaFerramenta[]> {
  const desde = new Date(agora.getTime() - JANELA_DAS_ULTIMAS_EXECUCOES_DIAS * 24 * 60 * 60 * 1000);
  const args = {
    p_org: orgId,
    p_tool: nome,
    p_desde: desde.toISOString(),
    p_limite: QUANTAS_ULTIMAS_EXECUCOES,
  };
  const nova = await admin.rpc("fn_execucoes_recentes_de_ferramenta", args);
  let linhas: LinhaDaExecucao[] | null = nova.data;
  if (nova.error && funcaoAusente(nova.error)) {
    const antiga = await admin.rpc("fn_ultimas_execucoes_de_ferramenta", args);
    if (antiga.error) throw new Error(`fn_ultimas_execucoes_de_ferramenta: ${antiga.error.message}`);
    linhas = antiga.data;
  } else if (nova.error) {
    throw new Error(`fn_execucoes_recentes_de_ferramenta: ${nova.error.message}`);
  }
  return (linhas ?? [])
    .slice(0, QUANTAS_ULTIMAS_EXECUCOES)
    .map((l) => ({
      executada_em: l.executada_em,
      agente: l.agent_id ? { id: l.agent_id, name: l.agent_name } : null,
      estado: l.estado && ESTADOS.has(l.estado) ? (l.estado as EstadoDaExecucao) : null,
      conversa: l.conversation_id ? { id: l.conversation_id, contato: l.contact_name ?? null } : null,
    }));
}
