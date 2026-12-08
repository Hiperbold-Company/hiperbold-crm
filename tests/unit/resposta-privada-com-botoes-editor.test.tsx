/**
 * "Responder em privado" › Botões (opcional): ida e volta do editor. O que o
 * painel grava passa no schema do grafo, e remover o último botão some com a
 * chave `botoes` (grafo igual ao antigo). NÃO prova a aparência: jsdom não pinta.
 */
import { useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { RespostaPrivadaForm } from "@/components/fluxos/editor/forms/automacao/InstagramForms";
import { flowNodeSchema, type InstagramPrivateReplyConfig } from "@/lib/followup/graph-schema";

afterEach(cleanup);

function montar(inicial: InstagramPrivateReplyConfig) {
  const visto: { config: InstagramPrivateReplyConfig } = { config: inicial };
  function Painel() {
    const [config, setConfig] = useState(inicial);
    visto.config = config;
    return (
      <RespostaPrivadaForm
        config={config}
        onChange={(c) => {
          visto.config = c;
          setConfig(c);
        }}
      />
    );
  }
  render(<Painel />);
  return visto;
}

const valido = (config: unknown) =>
  flowNodeSchema.safeParse({ id: "p", label: "Privada", position: { x: 0, y: 0 }, type: "instagram_private_reply", config }).success;

describe("Responder em privado › Botões (opcional)", () => {
  it("adiciona um botão de resposta e um de link; o que grava passa no schema", async () => {
    const u = userEvent.setup();
    const visto = montar({ text: "Siga o perfil e toque abaixo" });
    await u.click(screen.getByTestId("instagram-privada-adicionar-botao-resposta"));
    await u.type(screen.getByTestId("instagram-privada-botao-1-titulo"), "Me envie");
    await u.click(screen.getByTestId("instagram-privada-adicionar-botao-link"));
    await u.type(screen.getByTestId("instagram-privada-botao-2-titulo"), "Acessar Agora");
    await u.type(screen.getByTestId("instagram-privada-botao-2-url"), "https://hiperbold.com.br/material");

    expect(visto.config).toEqual({
      text: "Siga o perfil e toque abaixo",
      botoes: [
        { tipo: "resposta", titulo: "Me envie" },
        { tipo: "link", titulo: "Acessar Agora", url: "https://hiperbold.com.br/material" },
      ],
    });
    expect(valido(visto.config)).toBe(true);
    expect(screen.getByText("8 / 20")).toBeTruthy();
  });

  it("o título para em 20 caracteres e o 4º botão fica desligado", async () => {
    const u = userEvent.setup();
    montar({ text: "Oi", botoes: [{ tipo: "resposta", titulo: "A" }, { tipo: "resposta", titulo: "B" }] });
    await u.click(screen.getByTestId("instagram-privada-adicionar-botao-resposta"));
    await u.type(screen.getByTestId("instagram-privada-botao-3-titulo"), "x".repeat(25));
    expect((screen.getByTestId("instagram-privada-botao-3-titulo") as HTMLInputElement).value).toHaveLength(20);
    expect((screen.getByTestId("instagram-privada-adicionar-botao-resposta") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("instagram-privada-adicionar-botao-link") as HTMLButtonElement).disabled).toBe(true);
  });

  it("link que não é https mostra o aviso", async () => {
    const u = userEvent.setup();
    montar({ text: "Oi", botoes: [{ tipo: "link", titulo: "Abrir", url: "" }] });
    await u.type(screen.getByTestId("instagram-privada-botao-1-url"), "http://exemplo.com");
    expect(screen.getByText("O link precisa começar com https://")).toBeTruthy();
  });

  it("remover o último botão some com a chave `botoes` (grafo igual ao antigo)", async () => {
    const u = userEvent.setup();
    const visto = montar({ text: "Oi", botoes: [{ tipo: "resposta", titulo: "Me envie" }] });
    await u.click(screen.getByTestId("instagram-privada-botao-1-remover"));
    expect(visto.config).toEqual({ text: "Oi" });
    expect("botoes" in visto.config).toBe(false);
  });
});
