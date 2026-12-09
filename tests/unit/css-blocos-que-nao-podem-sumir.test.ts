import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Blocos de `app/globals.css` que já sumiram numa junção de lote.
 *
 * No lote da 2.14.0, uma branch que vinha da prévia trouxe um `globals.css` que
 * nunca tinha tido estes blocos, e a junção os apagou sem conflito nenhum: build
 * verde, tela errada (a borda na cor da etapa das colunas do Funil sumiu). O CSS
 * não tem compilador que reclame de regra ausente; este teste é quem reclama.
 */

const CSS = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");

/** Recorta `<seletor> { … }` ancorado em início de linha; falha se não houver. */
function bloco(seletor: string): string {
  const rx = new RegExp(`^${seletor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{`, "m");
  const i = CSS.search(rx);
  if (i < 0) throw new Error(`não achei o bloco \`${seletor}\` em globals.css`);
  return CSS.slice(i, CSS.indexOf("\n}", i));
}

describe("globals.css — blocos que uma junção já apagou", () => {
  it("a coluna do quadro com cor de etapa desenha a borda que esvanece", () => {
    const b = bloco('[data-etapa-do-quadro][style*="--cor-da-etapa"]::before');
    expect(b).toContain("var(--cor-da-etapa)");
    expect(b).toContain('content: ""');
  });

  it("o cabeçalho preso da etapa leva a linha do topo, acompanhando a curva", () => {
    const b = bloco(
      '[data-etapa-do-quadro][style*="--cor-da-etapa"] > [data-cabecalho-da-etapa]::before',
    );
    expect(b).toContain("var(--cor-da-etapa)");
    // Faixa da altura do raio com máscara, e não barra reta de 2px (patch 2.10.4).
    expect(b).toMatch(/height:\s*0\.75rem/);
    expect(b).toContain("mask:");
  });

  it("o botão Ver contato da lateral do Chat segue o estilo dos links de ação", () => {
    expect(CSS).toContain('[data-rd-chat="contato-acoes"] > [data-testid="ver-contato"]');
  });

  it("a ficha do contato aberta no painel do Chat tem regras próprias", () => {
    expect(CSS).toContain('[data-rd-contatos="ficha"]:not([data-em-painel])');
    expect(CSS).toContain(
      '[data-rd-contatos="ficha"][data-em-painel] [data-rd-contatos="ficha-identidade"]',
    );
    expect(CSS).toContain(
      '[data-rd-contatos="ficha"][data-em-painel] [data-rd-contatos="ficha-cabecalho"]',
    );
  });
});
