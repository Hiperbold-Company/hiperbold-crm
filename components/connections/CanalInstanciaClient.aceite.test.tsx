// @vitest-environment jsdom
/** Instância não pareada: a rota pede o aceite do risco, e a tela mostra o aviso sem perder o que foi digitado. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/api/client", async (original) => ({
  ...(await original<object>()),
  apiClient: { get: h.get, post: h.post, delete: vi.fn() },
}));

import { ApiError } from "@/lib/api/types";
import { CanalInstanciaClient } from "./CanalInstanciaClient";

const ROTA = "/api/v1/channels/instancia";
const DADOS = { servidor: "https://qr.exemplo.com", token: "token-da-instancia-1", nome: null };

beforeEach(() => {
  vi.clearAllMocks();
  h.get.mockImplementation(async (url: string) =>
    url.endsWith("/aceite-do-risco")
      ? { data: { exigir: true, texto: "Aviso da casa." } }
      : { data: { label: "API não oficial", conexoes: [] } },
  );
  h.post.mockImplementation(async (_u: string, corpo: { aceite_do_risco?: boolean }) => {
    if (!corpo.aceite_do_risco) throw new ApiError(422, "aceite_do_risco_obrigatorio", undefined, "r", "Leia e aceite");
    return { data: { conexao: { id: "c1", display_name: "x", phone_number: null, status: "SCAN_QR_CODE" }, webhook: { registrado: true, aviso: null } } };
  });
});

it("mostra o aviso só quando a rota pede, e continua com os mesmos dados", async () => {
  render(<QueryClientProvider client={new QueryClient()}><CanalInstanciaClient /></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText("Servidor"), { target: { value: DADOS.servidor } });
  fireEvent.change(screen.getByLabelText("Token da instância"), { target: { value: DADOS.token } });
  expect(screen.queryByTestId("aceite-do-risco")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Conectar" }));

  expect(await screen.findByText("Aviso da casa.")).toBeTruthy();
  expect(h.post).toHaveBeenCalledWith(ROTA, DADOS);
  fireEvent.click(screen.getByLabelText("Li e aceito"));
  fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
  await waitFor(() => expect(h.post).toHaveBeenLastCalledWith(ROTA, { ...DADOS, aceite_do_risco: true }));
  await waitFor(() => expect(screen.queryByTestId("aceite-do-risco")).toBeNull());
});
