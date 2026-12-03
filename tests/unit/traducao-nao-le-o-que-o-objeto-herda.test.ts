import { describe, expect, it } from "vitest";

import { leitorDeCatalogos } from "@/lib/i18n/catalogos";
import { traduzir } from "@/lib/i18n/dicionario";

/**
 * O dicionário e os catálogos são objetos literais: sem `Object.hasOwn`, um texto igual a uma
 * propriedade herdada ("constructor", "__proto__", "toString") devolvia a função do protótipo
 * em vez do próprio texto.
 */
describe("tradução não lê o que o objeto herda", () => {
  for (const texto of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    it(`"${texto}" volta como texto em en e es`, () => {
      expect(traduzir(texto, "en")).toBe(texto);
      expect(traduzir(texto, "es")).toBe(texto);
    });
  }

  it("o leitor de catálogos devolve undefined para propriedade herdada e lê a própria", () => {
    const ler = leitorDeCatalogos({ en: { Fila: "Queue" } });
    expect(ler("en", "constructor")).toBeUndefined();
    expect(ler("en", "__proto__")).toBeUndefined();
    expect(ler("en", "Fila")).toBe("Queue");
  });

  it("controle: frase do dicionário segue traduzida", () => {
    expect(traduzir("Fila", "es")).toBe("Cola");
  });
});
