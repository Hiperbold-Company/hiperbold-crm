/**
 * ANOTAÇÕES DO CLIENTE no Inbox.
 *
 *  1. sem anotação: quem edita vê "Adicionar anotação"; quem só lê vê o aviso;
 *  2. com anotação: o texto aparece como nota, e o lápis abre a edição;
 *  3. salvar manda só `anotacao: { texto, anterior }` — quem troca a chave sobre
 *     a ficha é o SERVIDOR (`patchContactHandler`), nunca o `custom_fields` inteiro;
 *  4. no 409 (outra pessoa salvou no meio) a tela relê e o próximo salvar parte
 *     da anotação nova, mantendo o texto digitado.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  campos: {} as Record<string, unknown>,
  relido: {} as Record<string, unknown>,
  atualizar: vi.fn(),
  falhou: false,
  refetch: vi.fn(),
}));

vi.mock("@/hooks/contacts/useContact", () => ({
  useContact: () => ({
    data: estado.falhou ? undefined : { data: { custom_fields: estado.campos } },
    isLoading: false,
    refetch: estado.refetch,
  }),
}));
vi.mock("@/hooks/contacts/useUpdateContact", () => ({
  useUpdateContact: () => ({ mutateAsync: estado.atualizar, isPending: false }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ApiError } from "@/lib/api/types";

import { AnotacoesDoCliente } from "./AnotacoesDoCliente";

const CONTATO = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  estado.falhou = false;
  estado.campos = {};
  estado.relido = {};
  estado.atualizar.mockReset().mockResolvedValue({});
  estado.refetch
    .mockReset()
    .mockImplementation(async () => ({ data: { data: { custom_fields: estado.relido } } }));
});

describe("Anotações do cliente", () => {
  it.each([true, false])("ficha que não carregou não vira anotação vazia (pode editar: %s)", (podeEditar) => {
    estado.falhou = true;
    render(<AnotacoesDoCliente contactId={CONTATO} podeEditar={podeEditar} />);

    expect(screen.queryByTestId("adicionar-anotacao")).toBeNull();
    expect(screen.queryByText("Nenhuma anotação sobre este cliente.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(estado.refetch).toHaveBeenCalledOnce();
  });

  it("sem anotação: quem edita vê o botão; quem só lê vê o aviso", () => {
    const { unmount } = render(<AnotacoesDoCliente contactId={CONTATO} podeEditar />);
    expect(screen.getByTestId("adicionar-anotacao")).toBeTruthy();
    unmount();

    render(<AnotacoesDoCliente contactId={CONTATO} podeEditar={false} />);
    expect(screen.queryByTestId("adicionar-anotacao")).toBeNull();
    expect(screen.getByText("Nenhuma anotação sobre este cliente.")).toBeTruthy();
  });

  it("com anotação: o texto aparece e o lápis abre a edição com ele", () => {
    estado.campos = { diag_observacoes: "Loja de enxoval em Recife.\nEntregar à tarde." };
    render(<AnotacoesDoCliente contactId={CONTATO} podeEditar />);

    expect(screen.getByTestId("anotacao-do-cliente").textContent).toContain("Entregar à tarde.");
    fireEvent.click(screen.getByTestId("editar-anotacao"));
    expect((screen.getByTestId("texto-da-anotacao") as HTMLTextAreaElement).value).toContain("Loja de enxoval");
  });

  it("salvar manda só a anotação e a versão que a edição abriu — nunca o mapa inteiro", async () => {
    estado.campos = { tamanho: "M" };
    render(<AnotacoesDoCliente contactId={CONTATO} podeEditar />);

    fireEvent.click(screen.getByTestId("adicionar-anotacao"));
    fireEvent.change(screen.getByTestId("texto-da-anotacao"), { target: { value: "Compra no atacado todo mês." } });
    fireEvent.click(screen.getByTestId("salvar-anotacao"));

    await waitFor(() => expect(estado.atualizar).toHaveBeenCalled());
    expect(estado.atualizar).toHaveBeenCalledWith({
      anotacao: { texto: "Compra no atacado todo mês.", anterior: "" },
    });
  });
});

describe("Anotações do cliente — conflito com outra pessoa", () => {
  it("no 409 relê a ficha, mantém o texto digitado e o próximo salvar parte da anotação nova", async () => {
    estado.campos = { diag_observacoes: "Antiga." };
    estado.relido = { diag_observacoes: "Escrita pela colega." };
    estado.atualizar
      .mockRejectedValueOnce(new ApiError(409, "conflito_de_edicao", undefined, "req", "Outra pessoa alterou."))
      .mockResolvedValueOnce({});
    render(<AnotacoesDoCliente contactId={CONTATO} podeEditar />);

    fireEvent.click(screen.getByTestId("editar-anotacao"));
    fireEvent.change(screen.getByTestId("texto-da-anotacao"), { target: { value: "Minha versão." } });
    fireEvent.click(screen.getByTestId("salvar-anotacao"));

    await waitFor(() => expect(estado.refetch).toHaveBeenCalled());
    expect(estado.atualizar).toHaveBeenNthCalledWith(1, { anotacao: { texto: "Minha versão.", anterior: "Antiga." } });
    expect((screen.getByTestId("texto-da-anotacao") as HTMLTextAreaElement).value).toBe("Minha versão.");

    fireEvent.click(screen.getByTestId("salvar-anotacao"));
    await waitFor(() => expect(estado.atualizar).toHaveBeenCalledTimes(2));
    expect(estado.atualizar).toHaveBeenNthCalledWith(2, {
      anotacao: { texto: "Minha versão.", anterior: "Escrita pela colega." },
    });
  });
});

describe("Anotações do cliente — apagar o texto", () => {
  it("salvar vazio manda texto vazio (o servidor tira a chave)", async () => {
    estado.campos = { diag_observacoes: "Antiga." };
    render(<AnotacoesDoCliente contactId={CONTATO} podeEditar />);

    fireEvent.click(screen.getByTestId("editar-anotacao"));
    fireEvent.change(screen.getByTestId("texto-da-anotacao"), { target: { value: "   " } });
    fireEvent.click(screen.getByTestId("salvar-anotacao"));

    await waitFor(() => expect(estado.atualizar).toHaveBeenCalled());
    expect(estado.atualizar).toHaveBeenCalledWith({ anotacao: { texto: "   ", anterior: "Antiga." } });
  });
});

describe("Anotações do cliente — digitar enquanto grava", () => {
  it("o que foi digitado durante a gravação fica no campo, e o próximo salvar parte do que foi gravado", async () => {
    let terminar!: (v: unknown) => void;
    estado.atualizar.mockReturnValueOnce(new Promise((resolve) => { terminar = resolve; })).mockResolvedValueOnce({});
    render(<AnotacoesDoCliente contactId={CONTATO} podeEditar />);

    fireEvent.click(screen.getByTestId("adicionar-anotacao"));
    fireEvent.change(screen.getByTestId("texto-da-anotacao"), { target: { value: "Primeira parte." } });
    fireEvent.click(screen.getByTestId("salvar-anotacao"));
    fireEvent.change(screen.getByTestId("texto-da-anotacao"), { target: { value: "Primeira parte. E a segunda." } });
    await act(async () => terminar({ data: { custom_fields: { diag_observacoes: "Primeira parte." } } }));

    expect((screen.getByTestId("texto-da-anotacao") as HTMLTextAreaElement).value).toBe("Primeira parte. E a segunda.");
    fireEvent.click(screen.getByTestId("salvar-anotacao"));
    await waitFor(() => expect(estado.atualizar).toHaveBeenCalledTimes(2));
    expect(estado.atualizar).toHaveBeenNthCalledWith(2, {
      anotacao: { texto: "Primeira parte. E a segunda.", anterior: "Primeira parte." },
    });
  });
});
