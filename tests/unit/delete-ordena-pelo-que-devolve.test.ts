/**
 * Num DELETE ou UPDATE, o PostgREST ordena as linhas que devolve: coluna do `order` fora do `select` vira
 * "column does not exist" e nada é apagado. O dublê de banco dos testes não reproduz isso, então a regra é
 * conferida no código.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const arquivos = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return arquivos(p);
    return /\.tsx?$/.test(p) && !p.includes(".test.") ? [p] : [];
  });

function colunasForaDoSelect(codigo: string): string[][] {
  return [...codigo.matchAll(/\.(?:delete|update)\(/g)].flatMap((m) => {
    const cadeia = codigo.slice(m.index).split(";")[0]!;
    const ordem = [...cadeia.matchAll(/\.order\("([^"]+)"/g)].map((o) => o[1]!);
    if (ordem.length === 0) return [];
    const devolvidas = (/\.select\("([^"]*)"/.exec(cadeia)?.[1] ?? "").split(",").map((c) => c.trim());
    return [devolvidas.includes("*") ? [] : ordem.filter((c) => !devolvidas.includes(c))];
  });
}

describe("delete/update com order", () => {
  it("toda coluna da ordem está no select", () => {
    const medidos = ["app", "lib", "workers"].flatMap(arquivos).flatMap((arquivo) =>
      colunasForaDoSelect(readFileSync(arquivo, "utf8")).map((fora) => ({ arquivo, fora })),
    );
    expect(medidos.length).toBeGreaterThan(0);
    expect(medidos.filter((m) => m.fora.length > 0)).toEqual([]);
  });

  it("controle: a forma que falhava em produção é acusada", () => {
    expect(colunasForaDoSelect('x.delete().select("impressao").order("created_at").order("impressao").limit(5);')).toEqual([
      ["created_at"],
    ]);
  });
});
