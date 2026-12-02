/**
 * B3: a régua do motivo da leitura do documento. Barra controle (C0/C1),
 * formatador invisível (bidi, largura zero) e separador Unicode de linha e
 * parágrafo; aceita aspas curvas, travessão, acentos e chinês (F1).
 */
import { describe, expect, it } from "vitest";

import { motivoValido } from "./motivo-da-leitura";

describe("motivoValido", () => {
  it.each(["Emitir “nota fiscal” — pedido", "Conferir cadastro do cliente", "核对客户资料", "Atualização de endereço"])(
    "aceita %s",
    (m) => expect(motivoValido(m)).toBe(true),
  );

  it.each([
    ["quebra de linha", "Emitir\nnota"],
    ["C1 (U+0085)", "Emitir\u0085nota"],
    ["inversão bidi (U+202E)", "Emitir‮nota"],
    ["largura zero (U+200B)", "Emitir​nota"],
    ["separador de linha (U+2028)", "Emitir nota"],
    ["separador de parágrafo (U+2029)", "Emitir nota"],
  ])("recusa %s", (_nome, m) => expect(motivoValido(m)).toBe(false));

  it("tamanho: 3 a 200 depois de aparar", () => {
    expect(motivoValido("  ab ")).toBe(false);
    expect(motivoValido("abc")).toBe(true);
    expect(motivoValido("x".repeat(201))).toBe(false);
  });
});
