/**
 * "Uso por tipo" do Jev: quantas decisões cada tipo de tarefa teve no mês corrente.
 *
 * Fonte: `jev_observacoes` (uma linha por pergunta ao Jev, de toda tarefa menos o clima, que
 * guarda a nota na própria mensagem). A coluna `tarefa` é vocabulário ABERTO, então além das
 * tarefas conhecidas (`TAREFAS_DO_JEV`) pode haver linha com um nome que esta versão não
 * conhece (de uma versão mais nova que gravou, ou de uma tarefa retirada).
 *
 * Uma chamada só à RPC `fn_jev_uso_no_mes` (migration 1037, `security invoker`, a RLS vale): o
 * banco agrupa por `tarefa` e devolve decisões, comparadas e concordâncias — sem somar linhas
 * no TypeScript (teto de 1000 do PostgREST) e sem uma consulta por tarefa. Nomes desconhecidos
 * entram pelos de maior volume, até `TIPOS_DESCONHECIDOS_MAX`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { TAREFA_DO_CLIMA, TAREFAS_DO_JEV } from "./tarefas";

/** Quantos nomes desconhecidos, no máximo, a tela lista; passou disso, `mais_tipos` avisa. */
export const TIPOS_DESCONHECIDOS_MAX = 10;

export interface UsoDoTipo {
  /** O id gravado em `jev_observacoes.tarefa`. */
  tarefa: string;
  /** O nome de gente quando a tarefa é conhecida; `null` = a tela mostra o id cru. */
  rotulo: string | null;
  decisoes: number;
  /** As que tiveram os dois lados (Jev e IA de sempre). "Sem par" não entra. */
  comparadas: number;
  concordaram: number;
}

export interface UsoNoMes {
  /** O primeiro instante do mês, no fuso da organização (ISO). */
  desde: string;
  tipos: UsoDoTipo[];
  /** Há mais nomes desconhecidos do que `TIPOS_DESCONHECIDOS_MAX`. */
  mais_tipos: boolean;
}

type Cliente = Pick<SupabaseClient, "rpc">;

interface LinhaDoUso {
  tarefa: string;
  decisoes: number | string;
  comparadas: number | string;
  concordaram: number | string;
}

export async function lerUsoNoMes(
  db: Cliente,
  organizationId: string,
  desde: Date,
): Promise<{ uso: UsoNoMes; erro: string | null }> {
  const desdeIso = desde.toISOString();
  const vazio: UsoNoMes = { desde: desdeIso, tipos: [], mais_tipos: false };

  const { data, error } = await db.rpc("fn_jev_uso_no_mes", { p_org: organizationId, p_desde: desdeIso });
  if (error) return { uso: vazio, erro: error.message };

  const conhecidas = new Map<string, string>();
  for (const t of TAREFAS_DO_JEV) {
    if (t.id !== TAREFA_DO_CLIMA.id && !conhecidas.has(t.id)) conhecidas.set(t.id, t.rotulo);
  }

  const itens: UsoDoTipo[] = ((data ?? []) as LinhaDoUso[])
    .map((l) => ({
      tarefa: l.tarefa,
      rotulo: conhecidas.get(l.tarefa) ?? null,
      decisoes: Number(l.decisoes),
      comparadas: Number(l.comparadas),
      concordaram: Number(l.concordaram),
    }))
    .filter((i) => i.decisoes > 0);

  const porVolume = (a: UsoDoTipo, b: UsoDoTipo) => b.decisoes - a.decisoes || a.tarefa.localeCompare(b.tarefa);
  const tipos = itens.filter((i) => conhecidas.has(i.tarefa));
  const desconhecidos = itens.filter((i) => !conhecidas.has(i.tarefa)).sort(porVolume);
  tipos.push(...desconhecidos.slice(0, TIPOS_DESCONHECIDOS_MAX));
  const maisTipos = desconhecidos.length > TIPOS_DESCONHECIDOS_MAX;

  tipos.sort(porVolume);
  return { uso: { desde: desdeIso, tipos, mais_tipos: maisTipos }, erro: null };
}
