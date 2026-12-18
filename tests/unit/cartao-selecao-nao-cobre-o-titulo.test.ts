/**
 * No visual novo a caixa de seleção do cartão é absoluta (não empurra o título
 * no hover). Em modo de seleção ela fica visível em todos os cartões e cobria a
 * primeira letra do nome (relato de 18/12/2026, medido: 12 px por cima). A
 * regra abaixo abre espaço só quando a caixa está visível de vez.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");

describe("cartão do funil em modo de seleção", () => {
  it("a identidade abre espaço quando a caixa está visível", () => {
    const regra = css.match(
      /\[data-redesign="ligado"\] \[data-rd-pipeline="cartao-identidade"\]:has\(input\[data-slot="checkbox"\]\.opacity-100\)\s*\{([^}]*)\}/,
    );
    expect(regra?.[1]).toMatch(/padding-left:\s*22px/);
  });
});
