import { describe, expect, it } from "vitest";

import { LEITURAS_SIMULTANEAS } from "./em-lotes";
import { lerPaginadoEmLotes, lerPorCursor, lerTudo } from "./pagina";

type L = { id: string };
const linhas = (n: number): L[] => Array.from({ length: n }, (_, i) => ({ id: String(i).padStart(5, "0") }));
const MAX_ROWS = 1000;
const responder = (base: L[], de: number, ate: number, contar: boolean) => ({
  data: base.slice(de, Math.min(ate + 1, de + MAX_ROWS)),
  error: null,
  count: contar ? base.length : null,
});

describe("lerTudo", () => {
  it.each([0, 1, 1000, 1001, 7300])("%i linhas: todas, na ordem", async (n) => {
    const base = linhas(n);
    const r = await lerTudo<L>(async (a, b, c) => responder(base, a, b, c));
    expect(r).toEqual({ linhas: base, erro: null });
  });

  it("até o teto de páginas ao mesmo tempo, e nem uma a mais", async () => {
    const base = linhas(20_000);
    let agora = 0;
    let pico = 0;
    await lerTudo<L>(async (a, b, c) => {
      pico = Math.max(pico, ++agora);
      await new Promise((ok) => setTimeout(ok, 2));
      agora--;
      return responder(base, a, b, c);
    });
    expect(pico).toBe(LEITURAS_SIMULTANEAS);
  });

  it("linha que troca de lugar entre as páginas: relê em vez de perder uma e repetir outra", async () => {
    const base = linhas(1500);
    // Depois da primeira página, a linha 1200 vai para o começo: a 999 cai na segunda página.
    const movida = [base[1200]!, ...base.filter((_, i) => i !== 1200)];
    let primeira = true;
    const r = await lerTudo<L>(async (a, b, c) => {
      const usada = primeira ? base : movida;
      primeira = false;
      return responder(usada, a, b, c);
    });
    expect(r.erro).toBeNull();
    expect(new Set(r.linhas.map((l) => l.id)).size).toBe(1500);
    expect(r.linhas).toHaveLength(1500);
  });

  it("nunca fecha a conta: devolve erro e nenhuma linha", async () => {
    const r = await lerTudo<L>(async (a, b, c) => ({
      ...responder(linhas(1500), a, b, c),
      count: c ? 1600 : null,
    }));
    expect(r.linhas).toEqual([]);
    expect(r.erro).toMatch(/incompleta/);
  });
});

describe("lerPorCursor", () => {
  /** Página depois da linha `ultima`, cortada pelo servidor em `corte`. */
  const depois = (base: L[], ultima: L | null, corte: number) => ({
    data: base.filter((l) => !ultima || l.id > ultima.id).slice(0, corte),
    error: null,
  });

  it.each([
    [0, 1000], [1, 1000], [1000, 1000], [1001, 1000], [7300, 1000], [1000, 300], [900, 300],
  ])("%i linhas com o servidor cortando em %i: todas, na ordem", async (n, corte) => {
    const base = linhas(n);
    expect(await lerPorCursor<L>(async (u) => depois(base, u, corte))).toEqual({ linhas: base, erro: null });
  });

  it("linha nova no começo a cada página: nenhuma das outras é pulada, sem releitura e sem erro", async () => {
    const base = linhas(3500);
    let paginas = 0;
    const r = await lerPorCursor<L>(async (u) => {
      const agora = [...Array.from({ length: paginas++ }, (_, i) => ({ id: `!novo-${i}` })), ...base];
      return depois(agora, u, 1000);
    });
    expect(r).toEqual({ linhas: base, erro: null });
    expect(paginas).toBe(4);
  });

  it("linha que desceu durante a leitura vale uma vez, na versão mais nova", async () => {
    const paginas = [[{ id: "a", v: 1 }, { id: "b", v: 1 }], [{ id: "c", v: 1 }, { id: "a", v: 2 }], []];
    const r = await lerPorCursor<{ id: string; v: number }>(async () => ({ data: paginas.shift()!, error: null }));
    expect(r.linhas).toEqual([{ id: "b", v: 1 }, { id: "c", v: 1 }, { id: "a", v: 2 }]);
  });

  it("único negócio que mudou de posição entre as leituras: o cursor avançou, não é erro", async () => {
    const paginas = [[{ id: "a", v: 1 }], [{ id: "a", v: 2 }], []];
    const r = await lerPorCursor<{ id: string; v: number }>(async () => ({ data: paginas.shift()!, error: null }));
    expect(r).toEqual({ linhas: [{ id: "a", v: 2 }], erro: null });
  });

  it("falha no meio é erro sem linha nenhuma; cursor que não avança também, em vez de laço", async () => {
    const falha = await lerPorCursor<L>(async (u) =>
      u ? { data: null, error: { message: "timeout" } } : depois(linhas(2000), u, 1000),
    );
    expect(falha).toEqual({ linhas: [], erro: "timeout" });
    const parado = await lerPorCursor<L>(async () => ({ data: linhas(3), error: null }));
    expect(parado.linhas).toEqual([]);
    expect(parado.erro).toMatch(/cursor não avançou/);
  });
});

describe("lerPaginadoEmLotes", () => {
  it("cada lote é lido até o fim, e a falha de um é a falha da leitura", async () => {
    const ids = linhas(250).map((l) => l.id);
    const filhos = (lote: string[]) => lote.flatMap((id) => Array.from({ length: 12 }, (_, k) => ({ id: `${id}-${k}` })));
    const r = await lerPaginadoEmLotes<L>(ids, async (lote, a, b, c) => responder(filhos(lote), a, b, c));
    expect(r.linhas).toEqual(filhos(ids));

    const falha = await lerPaginadoEmLotes<L>(ids, async (lote, a, b, c) =>
      lote.includes(ids[249]!) && a > 0
        ? { data: null, error: { message: "timeout" }, count: null }
        : responder(filhos([...lote, ...lote.map((l) => `${l}x`)]), a, b, c),
    );
    expect(falha).toEqual({ linhas: [], erro: "timeout" });
  });
});
