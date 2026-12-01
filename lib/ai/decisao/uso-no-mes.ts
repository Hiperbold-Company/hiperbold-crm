/**
 * "Uso por tipo" do Jev: quantas decisões cada tipo de tarefa teve no mês corrente.
 *
 * Fonte: `jev_observacoes` (uma linha por pergunta ao Jev, de toda tarefa menos o clima, que
 * guarda a nota na própria mensagem). A coluna `tarefa` é vocabulário ABERTO, então além das
 * tarefas conhecidas (`TAREFAS_DO_JEV`) pode haver linha com um nome que esta versão não
 * conhece (de uma versão mais nova que gravou, ou de uma tarefa retirada).
 *
 * Tudo é contagem no banco (`head`): somar linhas no TypeScript esbarraria no teto de 1000
 * linhas por resposta do PostgREST. Os nomes desconhecidos são descobertos um a um (a primeira
 * linha cujo `tarefa` ainda não foi visto), e cada um é contado também por `head`.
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

type Cliente = Pick<SupabaseClient, "from">;

export async function lerUsoNoMes(
  db: Cliente,
  organizationId: string,
  desde: Date,
): Promise<{ uso: UsoNoMes; erro: string | null }> {
  const desdeIso = desde.toISOString();
  const vazio: UsoNoMes = { desde: desdeIso, tipos: [], mais_tipos: false };

  const contagem = () =>
    db
      .from("jev_observacoes")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .gte("created_at", desdeIso);

  const contar = async (tarefa: string): Promise<{ item: UsoDoTipo | null; erro: string | null }> => {
    const [todas, comparadas, concordaram] = await Promise.all([
      contagem().eq("tarefa", tarefa),
      contagem().eq("tarefa", tarefa).not("concordou", "is", null),
      contagem().eq("tarefa", tarefa).eq("concordou", true),
    ]);
    const erro = todas.error?.message ?? comparadas.error?.message ?? concordaram.error?.message ?? null;
    if (erro) return { item: null, erro };
    return {
      item: {
        tarefa,
        rotulo: null,
        decisoes: todas.count ?? 0,
        comparadas: comparadas.count ?? 0,
        concordaram: concordaram.count ?? 0,
      },
      erro: null,
    };
  };

  const conhecidas = new Map<string, string>();
  for (const t of TAREFAS_DO_JEV) {
    if (t.id !== TAREFA_DO_CLIMA.id && !conhecidas.has(t.id)) conhecidas.set(t.id, t.rotulo);
  }

  const contadas = await Promise.all([...conhecidas.keys()].map(contar));
  const tipos: UsoDoTipo[] = [];
  for (const { item, erro } of contadas) {
    if (erro) return { uso: vazio, erro };
    if (item && item.decisoes > 0) tipos.push({ ...item, rotulo: conhecidas.get(item.tarefa) ?? null });
  }

  // O que sobra do total são nomes que esta versão não conhece.
  const total = await contagem();
  if (total.error) return { uso: vazio, erro: total.error.message };
  const soConhecidas = tipos.reduce((soma, t) => soma + t.decisoes, 0);
  let maisTipos = false;
  if ((total.count ?? 0) > soConhecidas) {
    const vistos = [...conhecidas.keys()];
    for (;;) {
      const proxima = await db
        .from("jev_observacoes")
        .select("tarefa")
        .eq("organization_id", organizationId)
        .gte("created_at", desdeIso)
        .not("tarefa", "in", `(${vistos.map((v) => `"${v}"`).join(",")})`)
        .limit(1);
      if (proxima.error) return { uso: vazio, erro: proxima.error.message };
      const nome = (proxima.data as Array<{ tarefa: string }> | null)?.[0]?.tarefa;
      if (!nome) break;
      if (vistos.length - conhecidas.size >= TIPOS_DESCONHECIDOS_MAX) {
        maisTipos = true;
        break;
      }
      vistos.push(nome);
      const { item, erro } = await contar(nome);
      if (erro) return { uso: vazio, erro };
      if (item) tipos.push(item);
    }
  }

  tipos.sort((a, b) => b.decisoes - a.decisoes || a.tarefa.localeCompare(b.tarefa));
  return { uso: { desde: desdeIso, tipos, mais_tipos: maisTipos }, erro: null };
}
