import type pg from "pg";

/**
 * A TRAVA DA RODADA DO CATÁLOGO POR FEED — uma batida do cron por vez.
 *
 * Uma rodada com muitas fotos pode passar do intervalo do agendador (ou alguém chamar o cron à mão
 * no meio de uma): duas rodadas juntas baixariam as mesmas fotos e disputariam o mesmo produto.
 * A segunda SAI na hora, sem esperar.
 *
 * Advisory lock de SESSÃO do Postgres, com a mesma forma de `comTravaDeRegistro`
 * (`lib/channels/meta/trava-de-registro.ts`): vale enquanto a conexão que o tomou existe, então
 * processo que morre no meio solta a trava junto, sem prazo a vencer nem linha órfã. Se não
 * conseguir soltar, a conexão é destruída em vez de voltar ao pool.
 */
export const CHAVE_DA_TRAVA = "catalog-feed-sync:rodada";

export type ResultadoDaTrava<T> = { ocupado: true } | { ocupado: false; valor: T };

export async function comTravaDaRodada<T>(
  pool: Pick<pg.Pool, "connect">,
  fn: () => Promise<T>,
): Promise<ResultadoDaTrava<T>> {
  const db = await pool.connect();
  let tomou = false;
  let destruir = false;
  try {
    const r = await db.query<{ locked: boolean }>("select pg_try_advisory_lock(hashtextextended($1,0)) as locked", [
      CHAVE_DA_TRAVA,
    ]);
    tomou = r.rows[0]?.locked === true;
    if (!tomou) return { ocupado: true };
    return { ocupado: false, valor: await fn() };
  } finally {
    try {
      if (tomou) await db.query("select pg_advisory_unlock(hashtextextended($1,0))", [CHAVE_DA_TRAVA]);
    } catch {
      destruir = true;
    } finally {
      db.release(destruir);
    }
  }
}
