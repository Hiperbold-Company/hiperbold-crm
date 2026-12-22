// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render as renderizar, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toast: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: h.toast, success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/api/client", async (original) => ({
  ...(await original<typeof import("@/lib/api/client")>()),
  apiClient: { get: h.get, post: h.post, delete: vi.fn() },
}));

import { ApiError } from "@/lib/api/types";
import { PareamentoQrClient } from "./PareamentoQrClient";

const render = (tela: React.ReactElement) =>
  renderizar(<QueryClientProvider client={new QueryClient()}>{tela}</QueryClientProvider>);
const ROTA = "/api/v1/channels/pareamento-qr";
let exigir = true;

beforeEach(() => {
  vi.clearAllMocks();
  exigir = true;
  h.get.mockImplementation(async (url: string) =>
    url.endsWith("/aceite-do-risco")
      ? { data: { exigir, texto: "Aviso da casa." } }
      : { data: { disponivel: true, pareamento: null } },
  );
  h.post.mockResolvedValue({
    data: {
      id: "s1",
      estado: "aguardando",
      qr: "data:image/png;base64,AA==",
      codigo: null,
      expira_em: "2099-01-01T00:00:00Z",
      aceite: { nome: "Ana Souza", em: "2026-12-21T14:32:00Z" },
    },
  });
});

describe("aviso de risco antes do QR Code", () => {
  it("exigido: o QR só vem depois de 'Li e aceito', e o registro aparece embaixo dele", async () => {
    render(<PareamentoQrClient />);
    expect(await screen.findByText("Aviso da casa.")).toBeTruthy();
    const continuar = screen.getByRole("button", { name: "Continuar" }) as HTMLButtonElement;
    expect(continuar.disabled).toBe(true);

    fireEvent.click(screen.getByLabelText("Li e aceito"));
    fireEvent.click(continuar);
    await waitFor(() => expect(h.post).toHaveBeenCalledWith(ROTA, { telefone: null, aceite_do_risco: true }));
    expect((await screen.findByTestId("risco-aceito-por")).textContent).toContain("Ana Souza");
  });

  it("sem exigência, a tela é a de sempre e o pedido não leva aceite", async () => {
    exigir = false;
    render(<PareamentoQrClient />);
    await waitFor(() => expect(h.get).toHaveBeenCalledWith("/api/v1/channels/aceite-do-risco"));
    expect(screen.queryByTestId("aceite-do-risco")).toBeNull();
  });

  it("registro que falhou: a frase aparece e o QR não", async () => {
    h.post.mockRejectedValue(new ApiError(503, "aceite_do_risco_nao_registrado", undefined, "r", "x"));
    render(<PareamentoQrClient />);
    fireEvent.click(await screen.findByLabelText("Li e aceito"));
    fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível registrar o aceite");
    expect(screen.getByTestId("aceite-do-risco")).toBeTruthy();
  });

  it("'Prefiro a API oficial' só existe onde a tela sabe levar até lá", async () => {
    const ir = vi.fn();
    const { unmount } = render(<PareamentoQrClient aoPreferirOficial={ir} />);
    fireEvent.click(await screen.findByRole("button", { name: "Prefiro a API oficial" }));
    expect(ir).toHaveBeenCalledTimes(1);
    unmount();
    render(<PareamentoQrClient />);
    await screen.findByTestId("aceite-do-risco");
    expect(screen.queryByRole("button", { name: "Prefiro a API oficial" })).toBeNull();
  });
});
