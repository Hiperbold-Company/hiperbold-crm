/**
 * Reconectar com código pelo número: quando o servidor não devolve o código (409 da rota), a tela
 * MOSTRA o motivo no painel, com "Tentar de novo". Antes, o QR seguia na tela e nada acontecia.
 *
 * A fronteira mockada é a REDE (`apiClient`); o componente roda de verdade.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";

const h = vi.hoisted(() => ({
  post: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: h.post, get: vi.fn(), delete: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/lib/redesign/dialogos", () => ({ useMarcaDosDialogos: () => () => undefined }));
vi.mock("@/hooks/contacts/useTelefoneExemplo", () => ({ useTelefoneExemplo: () => "5511999999999" }));

import { ReconectarConexao } from "@/components/connections/ReconectarConexao";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const QR = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
const FRASE = "Não foi possível gerar o código agora. Leia o QR Code ou tente de novo em instantes.";

async function abrirComQrEPedirCodigo() {
  render(<ReconectarConexao conexaoId={ID} aoConectar={() => undefined} />);
  fireEvent.click(screen.getByTestId("reconectar-botao"));
  await screen.findByTestId("reconectar-qr-imagem");
  fireEvent.click(screen.getByTestId("pareamento-alternar-codigo"));
  fireEvent.change(screen.getByLabelText("Número do WhatsApp (com DDI e DDD)"), {
    target: { value: "13529359655" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Gerar código" }));
}

beforeEach(() => {
  h.post.mockReset();
  h.toast.error.mockReset();
});
afterEach(cleanup);

describe("código pelo número que não saiu", () => {
  it("409 da rota: o painel mostra a frase e oferece Tentar de novo; o QR morto sai da tela", async () => {
    h.post
      .mockResolvedValueOnce({ data: { id: ID, estado: "aguardando", qr: QR, codigo: null } })
      .mockRejectedValueOnce(new ApiError(409, "state_conflict", undefined, "req-1", FRASE));

    await abrirComQrEPedirCodigo();

    const erro = await screen.findByTestId("reconectar-erro");
    expect(erro.textContent).toBe(FRASE);
    expect(screen.queryByTestId("reconectar-qr-imagem")).toBeNull();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    expect(h.post).toHaveBeenLastCalledWith(`/api/v1/channels/instancia/${ID}/reconectar`, {
      telefone: "13529359655",
    });
  });

  it("o código veio: aparece no lugar do QR, sem erro", async () => {
    h.post
      .mockResolvedValueOnce({ data: { id: ID, estado: "aguardando", qr: QR, codigo: null } })
      .mockResolvedValueOnce({ data: { id: ID, estado: "aguardando", qr: null, codigo: "WXYZ-9876" } });

    await abrirComQrEPedirCodigo();

    expect((await screen.findByTestId("reconectar-codigo")).textContent).toContain("WXYZ-9876");
    expect(screen.queryByTestId("reconectar-erro")).toBeNull();
  });
});
