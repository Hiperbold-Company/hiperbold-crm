import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";

const h = vi.hoisted(() => ({ push: vi.fn(), post: vi.fn(), criarNumero: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/contacts/useTelefoneExemplo", () => ({ useTelefoneExemplo: () => "+5511999990000" }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn().mockResolvedValue({ data: [] }), post: h.post },
}));
vi.mock("@/hooks/telefonia/usePhoneNumbers", () => ({
  usePhoneNumbers: () => ({ isLoading: false, data: [] }),
  useCreatePhoneNumber: () => ({ mutateAsync: h.criarNumero, isPending: false }),
  useUpdatePhoneNumber: () => ({ mutate: vi.fn() }),
}));

import { TelefoniaClient } from "./TelefoniaClient";

function montar() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TelefoniaClient podeCriarAgente />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.push.mockReset();
  h.post.mockReset();
  h.criarNumero.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

const abrirNumero = () => fireEvent.click(screen.getByRole("button", { name: "Novo número" }));
// Com o formulário de número aberto e sem agentes há um segundo atalho de mesmo nome; o do cabeçalho vem primeiro.
const abrirAgente = () => fireEvent.click(screen.getAllByRole("button", { name: "Novo agente de voz" })[0]!);

describe("Telefonia — cadastro de número", () => {
  it("Cadastrar chama a mutação com o payload certo, fecha e zera o formulário", async () => {
    montar();
    abrirNumero();
    fireEvent.change(screen.getByLabelText("Número (E.164)"), { target: { value: "  +5535911110000 " } });
    fireEvent.change(screen.getByLabelText("Rótulo (opcional)"), { target: { value: "Linha 1" } });
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar" }));

    await waitFor(() => expect(screen.queryByTestId("form-novo-numero")).toBeNull());
    expect(h.criarNumero).toHaveBeenCalledWith({
      number: "+5535911110000",
      label: "Linha 1",
      routing_mode: "ai",
      default_ai_agent_id: null,
      is_active: true,
    });

    abrirNumero();
    expect((screen.getByLabelText("Número (E.164)") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Rótulo (opcional)") as HTMLInputElement).value).toBe("");
  });

  it("Cancelar fecha sem chamar a mutação", () => {
    montar();
    abrirNumero();
    fireEvent.change(screen.getByLabelText("Número (E.164)"), { target: { value: "+5535911110000" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByTestId("form-novo-numero")).toBeNull();
    expect(h.criarNumero).not.toHaveBeenCalled();
  });
});

describe("Telefonia — criação de agente de voz", () => {
  it("criar faz o POST e navega para o editor", async () => {
    h.post.mockResolvedValue({ data: { id: "ag-1" } });
    montar();
    abrirAgente();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "  Bruna  " } });
    fireEvent.click(screen.getByRole("button", { name: "Criar agente de voz" }));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/app/ai/agents/ag-1"));
    expect(h.post).toHaveBeenCalledWith("/api/v1/ai/agents", { name: "Bruna", channel: "voice" });
  });

  it("erro do agente aparece, e Novo número → Novo agente de voz não traz nome nem erro de volta", async () => {
    h.post.mockRejectedValue(new ApiError(422, "invalid", undefined, "req-1", "Nome já usado"));
    montar();
    abrirAgente();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Bruna" } });
    fireEvent.click(screen.getByRole("button", { name: "Criar agente de voz" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Nome já usado");

    abrirNumero();
    expect(screen.queryByTestId("form-novo-agente-de-voz")).toBeNull();
    abrirAgente();
    expect((screen.getByLabelText("Nome") as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("durante a criação os dois botões de abertura ficam desabilitados", async () => {
    h.post.mockReturnValue(new Promise(() => undefined));
    montar();
    abrirAgente();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Bruna" } });
    fireEvent.click(screen.getByRole("button", { name: "Criar agente de voz" }));
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Novo número" }) as HTMLButtonElement).disabled).toBe(true),
    );
    expect((screen.getAllByRole("button", { name: "Novo agente de voz" })[0] as HTMLButtonElement).disabled).toBe(true);
  });
});
