import { TAMANHO_DA_PAGINA, lerPorCursor } from "@/lib/supabase/pagina";

/**
 * A posição como TEXTO, para o cursor. `position_in_stage` é `numeric`: como
 * número do JSON ela passaria por `double` e uma posição com mais de ~15 dígitos
 * voltaria arredondada, pulando ou repetindo negócio na virada da página.
 */
export const COLUNA_DO_CURSOR = "posicao_do_cursor:position_in_stage::text";

type LinhaComCursor = { id: string; posicao_do_cursor?: string | null };

/** O pedaço do builder do supabase-js que a leitura usa. */
interface ConsultaDeNegocios {
  gte(coluna: string, valor: string): this;
  or(filtro: string): this;
  order(coluna: string): this;
  limit(n: number): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

/**
 * TODOS os negócios de um funil, na ordem do quadro (`position_in_stage`, `id`),
 * por cursor sobre esse mesmo par. `id` desempata: posição repetida existe (lote
 * antigo gravou a mesma em N linhas) e, sem ele, os cartões trocariam de lugar de
 * uma leitura para outra (#3461).
 *
 * `montar` devolve a consulta com o `select` (incluindo `COLUNA_DO_CURSOR`) e os
 * filtros. Ela é chamada a cada página e tem de filtrar `organization_id` e
 * `pipeline_id`: são as primeiras colunas do índice
 * `idx_crm_leads_org_pipeline_position_id` (migration 0739).
 */
export async function lerNegociosDoFunil<T extends { id: string }>(
  montar: () => ConsultaDeNegocios,
): Promise<{ linhas: T[]; erro: string | null }> {
  const { linhas, erro } = await lerPorCursor<LinhaComCursor>(async (ultima) => {
    let consulta = montar();
    if (ultima) {
      const posicao = ultima.posicao_do_cursor;
      if (posicao === null || posicao === undefined) {
        return { data: null, error: { message: "leitura incompleta: negócio sem posição de cursor" } };
      }
      // O `gte` repete o começo do `or` porque o índice não usa um `or` como início.
      // Vale para quem não passa pela RLS linha a linha: para o atendente o Postgres
      // avalia a visibilidade ANTES de comparar `numeric` (operador não `leakproof`),
      // então cada página ainda confere o funil inteiro (medido por EXPLAIN em 21/12/2026).
      consulta = consulta
        .gte("position_in_stage", posicao)
        .or(`position_in_stage.gt.${posicao},and(position_in_stage.eq.${posicao},id.gt.${ultima.id})`);
    }
    const { data, error } = await consulta
      .order("position_in_stage")
      .order("id")
      .limit(TAMANHO_DA_PAGINA);
    return { data: data as LinhaComCursor[] | null, error };
  });
  return {
    linhas: linhas.map(({ posicao_do_cursor: _cursor, ...negocio }) => negocio as unknown as T),
    erro,
  };
}
