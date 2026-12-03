import { describe, expect, it } from "vitest";

import { aplicarAnotacao, CHAVE_DA_ANOTACAO, lerAnotacao, TETO_DA_ANOTACAO } from "./anotacao-do-cliente";

describe("anotação do cliente em custom_fields", () => {
  it("lê o texto gravado e trata valor que não é texto como vazio", () => {
    expect(lerAnotacao({ diag_observacoes: "Entregar à tarde." })).toBe("Entregar à tarde.");
    expect(lerAnotacao({ diag_observacoes: 42 })).toBe("");
    expect(lerAnotacao(null)).toBe("");
    expect(lerAnotacao([])).toBe("");
  });

  it("aplicar troca só a anotação e devolve o objeto completo, sem mutar a entrada", () => {
    const antes = { tamanho: "M", [CHAVE_DA_ANOTACAO]: "velha" };
    const depois = aplicarAnotacao(antes, "nova");
    expect(depois).toEqual({ tamanho: "M", diag_observacoes: "nova" });
    expect(antes[CHAVE_DA_ANOTACAO]).toBe("velha");
  });

  it("texto vazio remove a chave em vez de gravar string vazia", () => {
    expect(aplicarAnotacao({ tamanho: "M", diag_observacoes: "x" }, "  ")).toEqual({ tamanho: "M" });
  });

  it("corta no teto", () => {
    const longo = "a".repeat(TETO_DA_ANOTACAO + 50);
    expect(lerAnotacao(aplicarAnotacao({}, longo))).toHaveLength(TETO_DA_ANOTACAO);
  });
});
