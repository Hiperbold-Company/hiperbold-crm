/**
 * A data de término da repetição digitada pela metade (oficial #6867).
 *
 * O `<input type="date">` incompleto (ou impossível, como 31/02) devolve valor
 * vazio, o mesmo de "sem término": a série saía sem fim, sem aviso. O navegador
 * só conta a diferença em `validity.badInput`, que o jsdom não calcula — por
 * isso o teste o informa.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));

import { AgendarMensagemButton } from "./AgendarMensagem";

function abrirComRepeticao() {
  const onEscolher = vi.fn();
  render(<AgendarMensagemButton fuso="America/Sao_Paulo" onEscolher={onEscolher} />);
  fireEvent.click(screen.getByRole("button", { name: "Agendar mensagem" }));
  fireEvent.change(screen.getByTestId("agendar-repeticao"), { target: { value: "semanal" } });
  const termino = screen.getByLabelText("Termina em (opcional)") as HTMLInputElement;
  return { onEscolher, termino };
}

const incompleta = (input: HTMLInputElement, badInput: boolean) =>
  Object.defineProperty(input, "validity", { configurable: true, value: { badInput } });

describe("agendar com repetição — término", () => {
  it("data pela metade não vira série sem fim: avisa e não escolhe", () => {
    const { onEscolher, termino } = abrirComRepeticao();
    incompleta(termino, true);
    fireEvent.click(screen.getByRole("button", { name: "Escolher horário" }));

    expect(onEscolher).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Data de término incompleta ou inválida.");

    // Apagado o que estava pela metade, segue sem término (que é opcional).
    incompleta(termino, false);
    fireEvent.click(screen.getByRole("button", { name: "Escolher horário" }));
    expect(onEscolher).toHaveBeenCalledWith(expect.any(Date), expect.objectContaining({ termino: null }));
  });

  it("sem término preenchido a repetição segue sem fim", () => {
    const { onEscolher } = abrirComRepeticao();
    fireEvent.click(screen.getByRole("button", { name: "Escolher horário" }));
    expect(onEscolher).toHaveBeenCalledWith(expect.any(Date), expect.objectContaining({ termino: null }));
  });
});

describe("o aviso do término incompleto nos catálogos", () => {
  it.each(["tr", "zh-CN"])("%s tem tradução própria", (idioma) => {
    const chave = "Data de término incompleta ou inválida.";
    const catalogo = JSON.parse(
      readFileSync(join(process.cwd(), "lib/i18n/traducoes", `${idioma}.json`), "utf8"),
    ) as Record<string, string>;
    expect(catalogo[chave]).toBeTruthy();
    expect(catalogo[chave]).not.toBe(chave);
  });
});
