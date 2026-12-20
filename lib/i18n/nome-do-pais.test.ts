import { describe, expect, it } from "vitest";

import { nomeDoPais } from "./nome-do-pais";

const EUA = { codigo: "US", nome: "Estados Unidos" };

describe("nomeDoPais", () => {
  it("segue o idioma da tela", () => {
    expect(nomeDoPais(EUA, "en")).toBe("United States");
    expect(nomeDoPais({ codigo: "BR", nome: "Brasil" }, "en")).toBe("Brazil");
    expect(nomeDoPais(EUA, "pt-BR")).toBe("Estados Unidos");
  });

  it("código que o Intl não conhece fica com o nome do perfil, sem lançar", () => {
    expect(nomeDoPais({ codigo: "ZQ", nome: "Lugar" }, "en")).toBe("Lugar");
    expect(nomeDoPais({ codigo: "nada", nome: "Lugar" }, "en")).toBe("Lugar");
  });
});
