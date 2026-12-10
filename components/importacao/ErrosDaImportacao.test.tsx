/**
 * O CSV de "linhas com erro" leva o motivo, que pode trazer o valor que a
 * pessoa digitou na planilha. Uma célula que começa com `=`, `+`, `-` ou `@`
 * vira fórmula no Excel: o arquivo baixado tem de sair neutralizado. O teste
 * clica no botão de verdade e lê o Blob que iria para o download.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ErrosDaImportacao } from "./ErrosDaImportacao";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

let baixado: Blob | null = null;

beforeEach(() => {
  baixado = null;
  URL.createObjectURL = vi.fn((b: Blob) => {
    baixado = b;
    return "blob:erros";
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

async function baixar(erros: Array<{ linha: number; motivo: string }>): Promise<string[]> {
  render(<ErrosDaImportacao erros={erros} />);
  await userEvent.click(screen.getByRole("button", { name: "Baixar linhas com erro (.csv)" }));
  const texto = await baixado!.text();
  return texto.replace(/^﻿/, "").split("\r\n");
}

describe("ErrosDaImportacao — CSV de erros", () => {
  it("motivo que começa com = + - @ sai com a aspa simples na frente", async () => {
    const linhas = await baixar([
      { linha: 2, motivo: "=HYPERLINK(\"http://x\")" },
      { linha: 3, motivo: "+cmd" },
      { linha: 4, motivo: "-2+3" },
      { linha: 5, motivo: "@SOMA(A1)" },
    ]);
    expect(linhas.slice(1)).toEqual([
      '2;"\'=HYPERLINK(""http://x"")"',
      "3;'+cmd",
      "4;'-2+3",
      "5;'@SOMA(A1)",
    ]);
  });

  it("motivo comum passa intacto", async () => {
    const linhas = await baixar([{ linha: 7, motivo: "telefone inválido" }]);
    expect(linhas).toEqual(["Linha;Motivo", "7;telefone inválido"]);
  });
});
