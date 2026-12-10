import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * O editor de modelos da Meta mora no painel lateral de Conexões › Gerenciar
 * (~440 px) aberto numa janela larga. Com quebras pela largura da JANELA
 * (`lg:`/`sm:`), a prévia de 20rem entrava ao lado e o formulário ficava com
 * ~90 px: nome, cabeçalho e o exemplo do {{1}} ilegíveis (print do Filipe,
 * 10/12/2026). O layout tem de decidir pela largura do PAINEL.
 */
const arquivo = readFileSync(join(process.cwd(), "components/connections/FormularioDaDefinicao.tsx"), "utf8");
const classes = [...arquivo.matchAll(/className=(?:"([^"]*)"|\{cn\(\s*"([^"]*)")/g)].map((m) => m[1] ?? m[2] ?? "");

describe("editor de modelo da Meta cabe no painel", () => {
  it("nenhuma classe do formulário quebra pela largura da janela", () => {
    const pelaJanela = classes.flatMap((c) => c.split(/\s+/)).filter((c) => /^(sm|md|lg|xl|2xl):/.test(c));
    expect(pelaJanela).toEqual([]);
  });

  it("o formulário é um container e a prévia só vai ao lado com largura real", () => {
    expect(classes.some((c) => c.split(/\s+/).includes("@container"))).toBe(true);
    expect(classes.some((c) => c.includes("@3xl:grid-cols-[1fr_20rem]"))).toBe(true);
  });

  it("campos lado a lado têm base e quebram de linha em vez de encolher até zero", () => {
    const ladoALado = classes.filter((c) => /\bflex-1\b/.test(c) && /\bmin-w-0\b/.test(c) && !/\bresize\b/.test(c));
    for (const c of ladoALado) expect(c).toMatch(/\bbasis-48\b/);
  });
});
