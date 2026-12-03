/**
 * Ficha do contato › "O assistente ouviu isto na conversa" no redesign (protótipo v81,
 * Contatos): a troca de e-mail que a IA não grava sozinha vira esta proposta. Com a chave
 * ligada o cartão ganha as marcas `data-rd-proposta`; desligada, nenhuma.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { PropostasDeDado } from "@/components/contacts/PropostasDeDado";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const PROPOSTA = {
  id: "p1",
  campo: "email",
  valor_proposto: "rogerio.castilho@novaempresa.com.br",
  valor_anterior: "rogerio@castilhoimoveis.com.br",
  trecho: "Meu e-mail mudou",
  status: "pending",
  criada_em: "2026-12-02T12:00:00Z",
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ data: { items: [PROPOSTA] } }), { status: 200 })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("proposta de dado — redesign", () => {
  it("troca: a linha mostra Hoje → Novo e o botão é Trocar o e-mail (chave desligada também)", async () => {
    const { container } = render(<PropostasDeDado contactId="c1" podeDecidir />);
    await screen.findByText("rogerio.castilho@novaempresa.com.br");
    const linha = container.querySelector("li")!.textContent!;
    expect(linha).toMatch(/Hoje:\s*rogerio@castilhoimoveis\.com\.br\s*→\s*Novo:\s*rogerio\.castilho@novaempresa\.com\.br/);
    expect(linha).not.toContain("(hoje:");
    expect(screen.getByRole("button", { name: "Trocar o e-mail" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Está certo, salvar" })).toBeNull();
  });

  it("sem valor anterior fica como estava: Está certo, salvar, sem Hoje/Novo", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ data: { items: [{ ...PROPOSTA, valor_anterior: null }] } }), { status: 200 }),
      ),
    );
    const { container } = render(<PropostasDeDado contactId="c1" podeDecidir />);
    await screen.findByText("rogerio.castilho@novaempresa.com.br");
    expect(screen.getByRole("button", { name: "Está certo, salvar" })).toBeInTheDocument();
    expect(container.querySelector("li")!.textContent).not.toMatch(/Hoje:|Novo:/);
  });

  it("ligado: cartão, item, novo valor, valor de hoje e trecho levam a marca", async () => {
    const { container } = render(
      <ProvedorDoRedesign ligado>
        <PropostasDeDado contactId="c1" podeDecidir />
      </ProvedorDoRedesign>,
    );
    await screen.findByText("rogerio.castilho@novaempresa.com.br");
    for (const papel of ["cartao", "cabecalho", "ajuda", "item", "campo", "novo", "antes", "trecho"]) {
      expect(container.querySelector(`[data-rd-proposta="${papel}"]`), papel).not.toBeNull();
    }
    // Há valor anterior: é uma TROCA, e o botão diz isso.
    expect(screen.getByRole("button", { name: "Trocar o e-mail" })).toBeInTheDocument();
  });

  it("desligado: nenhuma marca do redesign", async () => {
    const { container } = render(<PropostasDeDado contactId="c1" podeDecidir />);
    await screen.findByText("rogerio.castilho@novaempresa.com.br");
    expect(container.querySelector("[data-rd-proposta]")).toBeNull();
  });
});
