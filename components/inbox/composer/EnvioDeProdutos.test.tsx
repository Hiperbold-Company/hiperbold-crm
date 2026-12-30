/**
 * O seletor ligado ao envio: o que a pessoa vê e o que acontece com o negócio. Dublado: só o cliente HTTP.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { EnvioDeProdutos } from "./EnvioDeProdutos";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));

const produto = {
  id: "p1",
  codigo: "C-1",
  nome: "Produto A",
  descricao: null,
  marca: null,
  preco_cents: 1000,
  moeda: "BRL",
  controla_estoque: false,
  quantidade: 0,
  ativo: true,
  origem: "manual",
  fotos: [],
};
const desfecho = (extra: Record<string, unknown>) => ({
  data: {
    canal_sem_imagem: false,
    produtos: [
      {
        product_id: "p1",
        nome: "Produto A",
        situacao: "enviado",
        na_fila: false,
        fotos_previstas: 0,
        fotos_enviadas: 0,
        motivo: null,
        mensagem: null,
        ...extra,
      },
    ],
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  api.patch.mockResolvedValue({ data: {} });
  api.get.mockImplementation(async (url: string) =>
    url.includes("/crm-summary")
      ? { data: { leads: [{ id: "lead-1", title: "Pedido", status: "open", value_cents: 5000, currency: "BRL" }] } }
      : { data: [produto], meta: { has_more: false } },
  );
});
afterEach(() => cleanup());

async function enviarAtualizandoONegocio() {
  const onFechar = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EnvioDeProdutos conversationId="c1" contactId="k1" aceitaImagem onFechar={onFechar} onInsertText={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText("Produto A"));
  fireEvent.click(await screen.findByRole("checkbox"));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Enviar no chat" }));
  });
  return onFechar;
}

it("enviado: atualiza o negócio e fecha (controle)", async () => {
  api.post.mockResolvedValue(desfecho({}));
  const onFechar = await enviarAtualizandoONegocio();
  await vi.waitFor(() => expect(onFechar).toHaveBeenCalled());
  expect(api.patch).toHaveBeenCalledWith("/api/v1/leads/lead-1", { value_cents: 6000 });
});

it("na fila: diz que o número está desconectado e não mexe no valor do negócio", async () => {
  api.post.mockResolvedValue(desfecho({ na_fila: true }));
  const onFechar = await enviarAtualizandoONegocio();
  expect(await screen.findByText(/A mensagem sai quando ele reconectar/)).toBeTruthy();
  expect(api.patch).not.toHaveBeenCalled();
  expect(onFechar).not.toHaveBeenCalled();
});

it("a rede caiu: pode ter saído, sem botão de mandar de novo e sem mexer no negócio", async () => {
  api.post.mockRejectedValue(new TypeError("Failed to fetch"));
  await enviarAtualizandoONegocio();
  expect(await screen.findByText(/Pode ter chegado ao cliente/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Enviar/ })).toBeNull();
  expect(api.patch).not.toHaveBeenCalled();
});
