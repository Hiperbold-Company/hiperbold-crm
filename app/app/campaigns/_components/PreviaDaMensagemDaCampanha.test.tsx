/**
 * "COMO A PESSOA VAI VER" — a prévia troca as variáveis pelo MESMO renderizador
 * do envio (com um nome de exemplo e a saudação da hora), preserva as quebras
 * de linha e mostra a imagem em cima do texto.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PreviaDaMensagemDaCampanha, textoDeExemplo } from "./PreviaDaMensagemDaCampanha";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

describe("textoDeExemplo", () => {
  it("troca nome, primeiro nome e saudação (no fuso dado)", () => {
    // 12:00 UTC = 09:00 em São Paulo.
    const texto = textoDeExemplo(
      "{{saudacao}}, {{primeiro_nome}}! Ficha de {{nome}}.",
      "Maria Silva",
      new Date("2026-12-03T12:00:00Z"),
      "America/Sao_Paulo",
    );
    expect(texto).toBe("Bom dia, Maria! Ficha de Maria Silva.");
  });

  it("a reserva só entra quando falta o dado — com o exemplo, vale o nome", () => {
    expect(textoDeExemplo('Oi {{primeiro_nome|"aluno"}}', "Maria Silva")).toBe("Oi Maria");
  });
});

describe("PreviaDaMensagemDaCampanha", () => {
  it("⭐ mostra a imagem em cima e o texto com as variáveis trocadas e as quebras de linha", () => {
    render(<PreviaDaMensagemDaCampanha texto={"{{saudacao}}, {{primeiro_nome}}!\nLinha 2"} imagemUrl="blob:foto" />);
    const previa = screen.getByTestId("previa-da-mensagem");
    const imagem = screen.getByTestId("previa-imagem");
    const texto = screen.getByTestId("previa-texto");
    expect(previa).toContainElement(imagem);
    expect(imagem).toHaveAttribute("src", "blob:foto");
    expect(texto.textContent).toMatch(/^(Bom dia|Boa tarde|Boa noite), Maria!\nLinha 2$/);
    expect(texto.textContent).not.toContain("{{");
    expect(texto).toHaveClass("whitespace-pre-wrap");
    // A imagem vem antes do texto.
    expect(imagem.compareDocumentPosition(texto) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("sem imagem e sem texto: nenhum <img>, e o convite para escrever", () => {
    render(<PreviaDaMensagemDaCampanha texto="" />);
    expect(screen.queryByTestId("previa-imagem")).not.toBeInTheDocument();
    expect(screen.queryByTestId("previa-texto")).not.toBeInTheDocument();
    expect(screen.getByText("A mensagem aparece aqui enquanto você escreve.")).toBeInTheDocument();
  });

  it("com conteúdo pronto (modelo aprovado), só emoldura", () => {
    render(
      <PreviaDaMensagemDaCampanha texto="ignorado">
        <p>corpo do modelo</p>
      </PreviaDaMensagemDaCampanha>,
    );
    expect(screen.getByTestId("previa-da-mensagem")).toHaveTextContent("corpo do modelo");
    expect(screen.queryByText("ignorado")).not.toBeInTheDocument();
  });
});
