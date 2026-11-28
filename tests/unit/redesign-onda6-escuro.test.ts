/**
 * Onda 6 do redesign: contraste no tema ESCURO com a chave ligada.
 *
 * Medido pela tela em 26/11 (getComputedStyle no navegador do homolog), com
 * dois defeitos que nenhuma onda tinha capturado, porque todas mediram só o
 * claro:
 *
 *   1. a pílula selecionada do padrão de lista pintava letra e contador com
 *      `--color-accent-600` (#0139b0), que no escuro fica azul-escuro sobre o
 *      fundo azul-escuro, e o contador levava `--color-accent-fg` (#0a1020)
 *      sobre esse mesmo #0139b0: 1,68:1. `--color-accent` muda com o tema
 *      (claro #0139b0, escuro #6f9bff); o degrau `-600` não muda;
 *   2. o botão destrutivo tem `text-white` fixo, e o vermelho do redesign no
 *      escuro (#e08a7a) dá 2,6:1 com branco.
 *
 * Este arquivo lê os tokens do bloco escuro do redesign em `app/globals.css` e
 * calcula o contraste: se alguém clarear o vermelho ou trocar a letra, quebra.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const raiz = path.resolve(__dirname, "../..");
const css = readFileSync(path.join(raiz, "app/globals.css"), "utf8");

/** O bloco `[data-redesign="ligado"][data-theme="dark"], ... { ... }` dos tokens. */
function blocoEscuroDoRedesign(): string {
  const inicio = css.indexOf('[data-redesign="ligado"][data-theme="dark"],\n[data-redesign="ligado"] [data-theme="dark"] {');
  expect(inicio).toBeGreaterThan(-1);
  return css.slice(inicio, css.indexOf("\n}", inicio));
}

function token(bloco: string, nome: string): string {
  const m = bloco.match(new RegExp(`${nome}:\\s*(#[0-9a-fA-F]{6})\\s*;`));
  if (!m?.[1]) throw new Error(`token ${nome} não é um hex literal no bloco escuro do redesign`);
  return m[1];
}

function luminancia(hex: string): number {
  const canal = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * canal(1) + 0.7152 * canal(3) + 0.0722 * canal(5);
}

function contraste(a: string, b: string): number {
  const [la, lb] = [luminancia(a), luminancia(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe("redesign no escuro: contraste", () => {
  const bloco = blocoEscuroDoRedesign();

  it("o contador da pílula ativa (accent-fg sobre accent) passa de 4,5:1", () => {
    expect(contraste(token(bloco, "--color-accent-fg"), token(bloco, "--color-accent"))).toBeGreaterThanOrEqual(4.5);
  });

  it("o degrau -600 do destaque não serve de fundo para accent-fg no escuro (é o defeito medido)", () => {
    expect(contraste(token(bloco, "--color-accent-fg"), token(bloco, "--color-accent-600"))).toBeLessThan(3);
  });

  it("a pílula do padrão de lista e a bolha das Chamadas usam o destaque do tema, não o degrau fixo", () => {
    for (const arquivo of ["components/redesign/ListaPadrao.tsx", "app/app/calls/_client.tsx"]) {
      const fonte = readFileSync(path.join(raiz, arquivo), "utf8");
      expect(fonte, arquivo).not.toContain("--color-accent-600");
    }
  });

  it("o botão destrutivo no escuro do redesign tem letra escura, e ela passa de 4,5:1 no vermelho", () => {
    expect(css).toMatch(
      /\[data-redesign="ligado"\]\[data-theme="dark"\] \[data-slot="button"\]\[data-variant="destructive"\],\s*\[data-redesign="ligado"\] \[data-theme="dark"\] \[data-slot="button"\]\[data-variant="destructive"\] \{\s*color: var\(--color-accent-fg\);/,
    );
    expect(contraste(token(bloco, "--color-accent-fg"), token(bloco, "--color-error"))).toBeGreaterThanOrEqual(4.5);
    expect(contraste("#ffffff", token(bloco, "--color-error"))).toBeLessThan(3);
  });
});
