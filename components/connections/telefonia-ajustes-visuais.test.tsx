import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/contacts/useTelefoneExemplo", () => ({ useTelefoneExemplo: () => "+5511999990000" }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn().mockResolvedValue({ data: [] }), post: vi.fn() },
}));
vi.mock("@/hooks/telefonia/usePhoneNumbers", () => ({
  usePhoneNumbers: () => ({
    isLoading: false,
    data: [
      { id: "a", number: "+5535911110000", label: "Principal", routing_mode: "ai", default_ai_agent_id: null, is_active: true },
      { id: "b", number: "+5535922220000", label: null, routing_mode: "human", default_ai_agent_id: null, is_active: false },
    ],
  }),
  useCreatePhoneNumber: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdatePhoneNumber: () => ({ mutate: vi.fn() }),
}));

import { TelefoniaClient } from "./TelefoniaClient";

function montar(redesign = false) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ProvedorDoRedesign ligado={redesign}>
        <TelefoniaClient podeCriarAgente />
      </ProvedorDoRedesign>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe("Telefonia — formulários no próprio painel", () => {
  it("Novo número abre inline, sem diálogo", () => {
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Novo número" }));
    expect(screen.getByTestId("form-novo-numero")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cadastrar" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByTestId("form-novo-numero")).toBeNull();
  });

  it("Novo agente de voz abre inline, sem diálogo", () => {
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Novo agente de voz" }));
    expect(screen.getByTestId("form-novo-agente-de-voz")).toBeTruthy();
    expect(screen.getByLabelText("Nome")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Telefonia — o estado do número aparece uma vez", () => {
  it("número ativo não mostra Badge; o Switch tem aria-label com o número", () => {
    montar();
    expect(screen.queryByText("Ativo")).toBeNull();
    expect(screen.getByRole("switch", { name: "Número +5535911110000 ativo" })).toBeTruthy();
  });

  it("número inativo mostra só o Badge Inativo", () => {
    montar();
    expect(screen.getAllByText("Inativo")).toHaveLength(1);
  });
});

describe("Telefonia — itens de estilo só com o redesign", () => {
  it("desligado: sem rótulo sobre os Selects nem quadrado do ícone", () => {
    const { container } = montar(false);
    expect(container.querySelector("[data-rd-voz]")).toBeNull();
    expect(screen.queryByText("Atendimento")).toBeNull();
  });

  it("ligado: rótulos sobre os Selects e ícone no quadrado", () => {
    const { container } = montar(true);
    expect(screen.getAllByText("Atendimento")).toHaveLength(2);
    expect(container.querySelectorAll('[data-rd-voz="icone"]')).toHaveLength(2);
  });
});
