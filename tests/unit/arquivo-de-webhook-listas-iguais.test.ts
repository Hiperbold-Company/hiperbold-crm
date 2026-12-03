import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { CABECALHOS_FORA_DO_ARQUIVO } from "@/lib/webhooks/arquivo-sem-segredo";

/**
 * A limpeza das linhas antigas do `webhook_events_log` (migration 1083 e o bloco dela no baseline)
 * repete em SQL a lista de cabeçalhos que o código tira do arquivo. As três listas têm de ser a
 * mesma: um nome acrescentado só no TypeScript deixaria as linhas antigas com o segredo.
 */

function listasDoSql(texto: string): string[][] {
  const listas: string[][] = [];
  for (const m of texto.matchAll(/lower\(e\.key\) in \(([^)]*)\)/g)) {
    listas.push([...(m[1] ?? "").matchAll(/'([^']+)'/g)].map((x) => x[1] ?? "").sort());
  }
  return listas;
}

const migration = readdirSync("supabase/migrations").find((f) => /_1083_/.test(f));

describe("arquivo de webhook: a lista do código e a da 1083 são a mesma", () => {
  const esperada = [...CABECALHOS_FORA_DO_ARQUIVO].sort();

  it("a migration 1083 existe", () => {
    expect(migration).toBeDefined();
  });

  it("migration: toda lista de cabeçalhos é igual à do código", () => {
    const listas = listasDoSql(readFileSync(`supabase/migrations/${migration}`, "utf8"));
    expect(listas.length).toBeGreaterThan(0);
    for (const l of listas) expect(l).toEqual(esperada);
  });

  it("baseline: o bloco da 1083 traz a mesma lista", () => {
    const base = readFileSync("supabase/baseline.sql", "utf8");
    const listas = listasDoSql(base).filter((l) => l.includes("x-pathname"));
    expect(listas.length).toBeGreaterThan(0);
    for (const l of listas) expect(l).toEqual(esperada);
  });
});
