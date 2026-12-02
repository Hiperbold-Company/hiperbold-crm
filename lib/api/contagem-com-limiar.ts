/**
 * CONTAGEM COM LIMIAR — exata no volume normal, estimada acima dele.
 *
 * As contagens que a IA pede pelo MCP (`crm_count_leads`, `crm_count_conversations`)
 * rodam a cada chamada de ferramenta, e `count: "exact"` faz o Postgres visitar
 * TODA linha que casa com o filtro. Numa empresa com centenas de milhares de
 * negócios, cada pergunta "quantos?" viraria várias varreduras inteiras.
 *
 * A regra: antes de contar, uma SONDA pergunta se existe a linha de número
 * `LIMIAR_DA_CONTAGEM_EXATA + 1` com os MESMOS filtros (`range(L, L)`: lê no
 * máximo L+1 entradas do índice e devolve uma só). Sem ela, todas as contagens
 * daquela consulta cabem no limiar e seguem exatas. Com ela, as contagens usam
 * `count: "planned"` (a estimativa do planejador, sem varrer) e a resposta leva
 * `aproximado: true`.
 *
 * O `GROUP BY` de verdade (uma consulta só para todos os status/etapas) pede
 * uma função no banco, isto é, migration — fora deste corte.
 */

/** Até aqui a contagem é exata; acima, estimativa do planejador (`count: "planned"`). */
export const LIMIAR_DA_CONTAGEM_EXATA = 10_000;

export type ModoDaContagem = "exact" | "planned";

/** O pedaço do construtor do PostgREST que a sonda usa. */
interface ConsultaComRange {
  range(
    de: number,
    ate: number,
  ): PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;
}

/**
 * Roda a sonda e diz o modo das contagens. `consulta` é a MESMA consulta da
 * contagem total (mesmos filtros, organização primeiro), com `select("id")`.
 */
export async function modoDaContagem(
  consulta: ConsultaComRange,
): Promise<{ modo: ModoDaContagem; erro: { message: string } | null }> {
  const { data, error } = await consulta.range(LIMIAR_DA_CONTAGEM_EXATA, LIMIAR_DA_CONTAGEM_EXATA);
  if (error) return { modo: "exact", erro: error };
  return { modo: (data ?? []).length > 0 ? "planned" : "exact", erro: null };
}
