/**
 * Banco em memória com o corte do PostgREST: toda resposta vem com no máximo
 * 1.000 linhas, sem erro. Filtro que o dublê não sabe aplicar (`or`, `not`,
 * `is`) passa tudo.
 */
export const CORTE = 1000;

type Linha = Record<string, unknown>;
type Filtro = (l: Linha) => boolean;

export function bancoEmMemoria(tabelas: Record<string, Linha[]>) {
  const cliente = {
    rpc: async () => ({ data: null, error: null }),
    from(nome: string) {
      const linhas = (tabelas[nome] ??= []);
      const filtros: Filtro[] = [];
      const ordem: string[] = [];
      let faixa: [number, number] | null = null;
      let limite = CORTE;
      let mudanca: Linha | null = null;
      let novas: Linha[] | null = null;
      let contar = false;

      function executar() {
        if (novas) {
          linhas.push(...novas);
          return { data: novas, error: null, count: null };
        }
        const achadas = linhas.filter((l) => filtros.every((f) => f(l)));
        if (mudanca) achadas.forEach((l) => Object.assign(l, mudanca));
        for (const coluna of [...ordem].reverse()) {
          achadas.sort((a, b) => String(a[coluna]).localeCompare(String(b[coluna])));
        }
        const [de, ate] = faixa ?? [0, Number.MAX_SAFE_INTEGER];
        const n = Math.min(CORTE, limite, ate - de + 1);
        return {
          data: achadas.slice(de, de + n).map((l) => ({ ...l })),
          error: null,
          count: contar ? achadas.length : null,
        };
      }

      const q = {
        select(_colunas?: string, opcoes?: { count?: string }) {
          contar = opcoes?.count === "exact";
          return q;
        },
        eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
        in: (c: string, v: unknown[]) => {
          const conjunto = new Set(v);
          filtros.push((l) => conjunto.has(l[c]));
          return q;
        },
        gt: (c: string, v: string) => (filtros.push((l) => String(l[c]) > v), q),
        lt: (c: string, v: string) => (filtros.push((l) => String(l[c]) < v), q),
        not: () => q,
        or: () => q,
        is: () => q,
        order: (c: string) => (ordem.push(c), q),
        range: (de: number, ate: number) => ((faixa = [de, ate]), q),
        limit: (n: number) => ((limite = n), q),
        update: (m: Linha) => ((mudanca = m), q),
        insert: (l: Linha | Linha[]) => ((novas = Array.isArray(l) ? l : [l]), q),
        upsert: async (l: Linha) => (linhas.push(l), { error: null }),
        single: async () => ({ data: executar().data[0] ?? null, error: null }),
        maybeSingle: async () => ({ data: executar().data[0] ?? null, error: null }),
        then: <R>(resolver: (r: ReturnType<typeof executar>) => R) =>
          Promise.resolve(executar()).then(resolver),
      };
      return q;
    },
  };
  return { cliente, tabelas };
}
