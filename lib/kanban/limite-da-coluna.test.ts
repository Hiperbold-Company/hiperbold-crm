import { describe, expect, it } from "vitest";

import { CARTOES_POR_VEZ, limiteDepoisDaMudanca } from "./limite-da-coluna";

const cartoes = (n: number, prefixo = "c") => Array.from({ length: n }, (_, i) => ({ id: `${prefixo}-${i}` }));
const LIMITE = CARTOES_POR_VEZ;

describe("limiteDepoisDaMudanca", () => {
  const antes = cartoes(250);

  it("quem entra no topo não empurra o último da tela para trás do botão", () => {
    expect(limiteDepoisDaMudanca(antes, [...cartoes(3, "novo"), ...antes], LIMITE, null)).toBe(103);
  });

  it("o cartão solto logo depois do último desenhado entra; sem ser o solto, fica atrás do botão", () => {
    const depois = [...antes.slice(0, 100), { id: "x" }, ...antes.slice(100)];
    expect(limiteDepoisDaMudanca(antes, depois, LIMITE, "x")).toBe(101);
    expect(limiteDepoisDaMudanca(antes, depois, LIMITE, null)).toBe(100);
  });

  it("um cartão da tela levado para o fim da etapa não faz a coluna inteira ser desenhada", () => {
    const depois = [...antes.slice(1), antes[0]!];
    expect(limiteDepoisDaMudanca(antes, depois, LIMITE, antes[0]!.id)).toBe(100);
  });

  it("nunca diminui quando a coluna encolhe", () => {
    expect(limiteDepoisDaMudanca(antes, antes.slice(0, 5), 200, null)).toBe(200);
  });
});
