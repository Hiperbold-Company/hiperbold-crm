/**
 * Conversão de tipo (`coluna::text`) no NOME do campo de um filtro é recusada pelo
 * PostgREST: 400 PGRST100 (medido na produção em 21/12/2026, com a busca de
 * Tenants parada por causa de `slug::text.ilike`). No `select` ela é válida, e em
 * SQL puro também; aqui só entram os filtros do supabase-js.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const OPERADORES = "eq|neq|gt|gte|lt|lte|like|ilike|match|imatch|is|isdistinct|in|cs|cd|ov|not|fts|plfts|phfts|wfts";
const CONVERSAO_EM_FILTRO = new RegExp(
  [
    // Dentro da expressão de `.or()`: `slug::text.ilike.…`
    `\\w::\\w+\\.(?:${OPERADORES})\\.`,
    // Como coluna de um filtro: `.ilike("slug::text", …)`
    `\\.(?:eq|neq|gt|gte|lt|lte|like|ilike|is|in|contains|containedBy|overlaps|not|filter|order)\\(\\s*["'\`][\\w>-]+::\\w+["'\`]`,
  ].join("|"),
);

describe("filtro do PostgREST sem conversão de tipo", () => {
  it("a régua acha as duas formas e deixa passar select e SQL", () => {
    expect("display_name.ilike.x,slug::text.ilike.x").toMatch(CONVERSAO_EM_FILTRO);
    expect('q.ilike("slug::text", "%a%")').toMatch(CONVERSAO_EM_FILTRO);
    expect('.select("id, posicao:position_in_stage::text")').not.toMatch(CONVERSAO_EM_FILTRO);
    expect("where s.id::text = $1 and c.id::text in ('a')").not.toMatch(CONVERSAO_EM_FILTRO);
  });

  it("nenhum filtro do código converte o tipo da coluna", () => {
    const arquivos = execFileSync(
      "git",
      ["grep", "-lE", "::[a-z]", "--", "app", "lib", "workers", "hooks", "components", "scripts"],
      { encoding: "utf8" },
    )
      .split("\n")
      .filter((a) => /\.tsx?$/.test(a) && !/\.test\.tsx?$/.test(a));
    expect(arquivos.length).toBeGreaterThan(10);
    const achados = arquivos.flatMap((arquivo) =>
      readFileSync(arquivo, "utf8")
        .split("\n")
        .flatMap((l, i) => (CONVERSAO_EM_FILTRO.test(l) ? [`${arquivo}:${i + 1}: ${l.trim()}`] : [])),
    );
    expect(achados).toEqual([]);
  });
});
