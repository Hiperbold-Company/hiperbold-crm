/**
 * A comparação das instruções: o sinal não faz parte do texto, o leitor de tela
 * ouve "entrou"/"saiu", e os espaços do original chegam intactos.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { DiffDoTexto } from "@/app/app/ai/agents/[id]/_components/DiffDoTexto";

afterEach(cleanup);

const linhas = (tipo: string) => [...screen.getByTestId("diff-do-texto").querySelectorAll(`[data-linha="${tipo}"]`)];
const texto = (linha: Element | undefined) => linha?.querySelector("[data-texto]")?.textContent;

describe("comparação das instruções", () => {
  it("o sinal é decorativo e não selecionável, e a mudança é dita em palavras", () => {
    render(<DiffDoTexto antes={"fica\nvelha"} depois={"fica\noutra coisa bem diferente"} />);
    for (const [tipo, sinal, falado] of [["entrou", "+", "entrou: "], ["saiu", "−", "saiu: "]] as const) {
      const [linha] = linhas(tipo);
      const marca = linha!.querySelector("[data-sinal]")!;
      expect(marca.textContent).toBe(sinal);
      expect(marca.getAttribute("aria-hidden")).toBe("true");
      expect(marca.className).toContain("select-none");
      expect(linha!.querySelector(".sr-only")?.textContent).toBe(falado);
    }
    const [igual] = linhas("igual");
    expect(igual!.querySelector("[data-sinal]")?.textContent).toBe("");
    expect(igual!.querySelector(".sr-only")).toBeNull();
  });

  it("preserva o recuo e os espaços duplos do original, sem sinal no texto", () => {
    render(<DiffDoTexto antes={"  - item  um"} depois={"  - item  um\n    nova  linha"} />);
    expect(texto(linhas("igual")[0])).toBe("  - item  um");
    expect(texto(linhas("entrou")[0])).toBe("    nova  linha");
  });

  it("na linha alterada no meio, o destaque não come nem acrescenta espaço", () => {
    render(<DiffDoTexto antes={"  - prazo  de 2 dias úteis"} depois={"  - prazo  de 5 dias úteis"} />);
    expect(texto(linhas("saiu")[0])).toBe("  - prazo  de 2 dias úteis");
    expect(texto(linhas("entrou")[0])).toBe("  - prazo  de 5 dias úteis");
    expect(linhas("entrou")[0]!.querySelector("strong")).toBeTruthy();
  });
});
