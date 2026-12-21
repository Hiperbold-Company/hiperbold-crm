import { IDS_POR_LOTE, comTeto } from "./em-lotes";

/**
 * Leitura de uma tabela por PÁGINAS, com o fim provado — nunca por página curta.
 *
 * ─── Por que existe ────────────────────────────────────────────────────────
 *
 * O PostgREST corta TODA resposta em `max_rows` (1000, `supabase/config.toml`)
 * sem erro nenhum: um `.limit(5000)` devolve 1000 linhas caladas, e um
 * `.select()` sem `.range()` devolve um pedaço arbitrário. Quem soma valor num
 * período e não pagina mostra um mês com 1.200 vendas como se fossem 1.000, e
 * não há como perceber isso na tela.
 *
 * O fim é provado pelo `count` exato da primeira página ou por página VAZIA —
 * nunca por página curta (`lib/agenda/protecao-followup.ts`): com `max_rows`
 * menor que a página, página curta não é fim. Quando o laço esgota as páginas
 * sem provar o fim, `truncado` sai `true` e a resposta avisa.
 *
 * Recebe uma FUNÇÃO que monta a consulta, não a consulta pronta, porque o
 * builder do supabase-js acumula os parâmetros e não pode receber `.range()`
 * duas vezes. A ordem descendente (coluna da janela, depois `id`) é o que
 * garante que o pedaço seja sempre o mais RECENTE — sem `.order()`, o PostgREST
 * devolve um pedaço arbitrário que muda de uma chamada para outra.
 */
export const TAMANHO_DA_PAGINA = 1000;
export const PAGINAS_MAXIMAS = 5;

export async function lerPaginado<T>(
  pagina: (
    inicio: number,
    fim: number,
    contar: boolean,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null; count: number | null }>,
): Promise<{ linhas: T[]; truncado: boolean; erro: string | null }> {
  const linhas: T[] = [];
  let total: number | null = null;
  for (let i = 0; i < PAGINAS_MAXIMAS; i++) {
    const { data, error, count } = await pagina(
      linhas.length,
      linhas.length + TAMANHO_DA_PAGINA - 1,
      i === 0,
    );
    if (error) return { linhas, truncado: false, erro: error.message };
    if (i === 0) total = count;
    const lote = data ?? [];
    linhas.push(...lote);
    if (lote.length === 0 || (total !== null && linhas.length >= total)) {
      return { linhas, truncado: false, erro: null };
    }
  }
  return { linhas, truncado: true, erro: null };
}

const TENTATIVAS_DE_LEITURA_COMPLETA = 3;

type LerPagina<T> = (
  inicio: number,
  fim: number,
  contar: boolean,
) => PromiseLike<{ data: T[] | null; error: { message: string } | null; count?: number | null }>;

/**
 * Lê TUDO ou devolve erro — nunca um pedaço. Para tela que mostra o conjunto
 * inteiro (o quadro do funil), onde faltar linha é negócio sumido.
 *
 * A primeira página conta o total e as outras vão em paralelo. O passo é o que a
 * primeira DEVOLVEU, e não o que se pediu: com `max_rows` menor que a página, o
 * passo pedido pularia linhas.
 *
 * Quem chama ordena com desempate por coluna única. Ainda assim, uma linha que
 * muda de lugar ENTRE as páginas pode vir em duas e empurrar outra para fora:
 * as repetidas saem pela `chave`, e linha faltando faz ler de novo.
 */
export async function lerTudo<T>(
  pagina: LerPagina<T>,
  chave: (linha: T) => string = (linha) => (linha as { id: string }).id,
): Promise<{ linhas: T[]; erro: string | null }> {
  for (let tentativa = 0; tentativa < TENTATIVAS_DE_LEITURA_COMPLETA; tentativa++) {
    const primeira = await pagina(0, TAMANHO_DA_PAGINA - 1, true);
    if (primeira.error) return { linhas: [], erro: primeira.error.message };
    const passo = primeira.data?.length ?? 0;
    const total = primeira.count ?? passo;
    const inicios: number[] = [];
    if (passo > 0) for (let i = passo; i < total; i += passo) inicios.push(i);
    const outras = await comTeto(inicios, async (i) => pagina(i, i + passo - 1, false));

    const porChave = new Map<string, T>();
    for (const resposta of [primeira, ...outras]) {
      if (resposta.error) return { linhas: [], erro: resposta.error.message };
      for (const linha of resposta.data ?? []) {
        if (!porChave.has(chave(linha))) porChave.set(chave(linha), linha);
      }
    }
    if (porChave.size >= total) return { linhas: [...porChave.values()], erro: null };
  }
  return { linhas: [], erro: "leitura incompleta: as linhas mudaram durante a paginação" };
}

/**
 * Lê TUDO seguindo um CURSOR: cada página começa depois da última linha da
 * anterior. Não conta o total nem pula linhas (`offset`), então linha que entra
 * no começo durante a leitura não desloca as páginas seguintes.
 *
 * `pagina(ultima)` devolve a página seguinte à linha `ultima` (`null` = a
 * primeira), sempre na mesma ordem TOTAL. Quem define o tamanho real da página é
 * o servidor (`max_rows`), então a primeira página curta não prova o fim. Prova:
 * página vazia, ou página menor que uma anterior (o servidor já mostrou que
 * entrega mais que isso).
 *
 * Linha que desceu durante a leitura aparece em duas páginas: vale a última
 * versão lida. A que subiu para trás do cursor sem ter sido lida fica de fora
 * desta leitura; é o evento do tempo real que faz a tela reler.
 */
export async function lerPorCursor<T>(
  pagina: (ultima: T | null) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  chave: (linha: T) => string = (linha) => (linha as { id: string }).id,
): Promise<{ linhas: T[]; erro: string | null }> {
  const porChave = new Map<string, T>();
  let ultima: T | null = null;
  let maiorPagina = 0;
  for (;;) {
    const { data, error } = await pagina(ultima);
    if (error) return { linhas: [], erro: error.message };
    const lote = data ?? [];
    for (const linha of lote) {
      porChave.delete(chave(linha));
      porChave.set(chave(linha), linha);
    }
    if (lote.length === 0 || lote.length < maiorPagina) {
      return { linhas: [...porChave.values()], erro: null };
    }
    const proxima: T = lote[lote.length - 1]!;
    // A linha INTEIRA, não só a chave: um negócio que desceu entre as duas leituras
    // volta como último com outra posição, e ali o cursor avançou.
    if (ultima !== null && JSON.stringify(proxima) === JSON.stringify(ultima)) {
      return { linhas: [], erro: "leitura incompleta: o cursor não avançou" };
    }
    ultima = proxima;
    maiorPagina = lote.length;
  }
}

/**
 * `lerTudo` para cada LOTE de um `.in(coluna, ids)`. `buscaEmLotes` protege o
 * tamanho da URL, mas cada lote é uma consulta só: serve para leitura 1:1 e corta
 * calada a que cresce com o filho (100 negócios com 12 tarefas são 1.200 linhas).
 */
export async function lerPaginadoEmLotes<T>(
  ids: readonly string[],
  pagina: (lote: string[], ...faixa: Parameters<LerPagina<T>>) => ReturnType<LerPagina<T>>,
  chave?: (linha: T) => string,
): Promise<{ linhas: T[]; erro: string | null }> {
  const lotes: string[][] = [];
  for (let i = 0; i < ids.length; i += IDS_POR_LOTE) lotes.push(ids.slice(i, i + IDS_POR_LOTE));
  const respostas = await comTeto(lotes, (lote) =>
    lerTudo<T>((inicio, fim, contar) => pagina(lote, inicio, fim, contar), chave),
  );
  const erro = respostas.find((r) => r.erro !== null)?.erro ?? null;
  return erro !== null
    ? { linhas: [], erro }
    : { linhas: respostas.flatMap((r) => r.linhas), erro: null };
}
