// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ lista: undefined as unknown[] | undefined, criar: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/actions/templates/criarRespostasProntas", () => ({ criarRespostasProntas: h.criar }));
vi.mock("@/hooks/inbox/useMessageTemplates", () => ({
  CHAVE_DOS_TEMPLATES: ["message-templates"],
  CHAVE_DOS_GRUPOS: ["message-template-groups"],
  useMoverTemplate: () => ({ mutate: vi.fn() }),
  useMoverGrupo: () => ({ mutate: vi.fn() }),
  useGruposDeRespostas: () => ({ data: [] }),
  useMessageTemplates: () => ({ data: h.lista, isLoading: false }),
}));

import { TemplatesClient } from "./TemplatesClient";

const PRONTAS = { tipo: "clinica", idioma: "pt-BR" };
function tela(prontas: typeof PRONTAS | undefined = PRONTAS) {
  const qc = new QueryClient();
  const invalidar = vi.spyOn(qc, "invalidateQueries");
  render(
    <QueryClientProvider client={qc}>
      <TemplatesClient canShare={Boolean(prontas)} currentUserId="u1" prontas={prontas} />
    </QueryClientProvider>,
  );
  return invalidar;
}
const convite = () => screen.queryByTestId("convite-de-respostas");

beforeEach(() => {
  vi.clearAllMocks();
  h.lista = [];
});

describe("convite das respostas prontas em Respostas rápidas", () => {
  it("sem nenhuma resposta: convida, cria as escolhidas e recarrega a lista", async () => {
    h.criar.mockResolvedValue({ ok: true, criadas: 6, semAtalho: 0 });
    const invalidar = tela();
    fireEvent.click(screen.getByRole("button", { name: "Ver as respostas" }));
    expect(screen.getByRole("dialog", { name: "Respostas prontas para Clínica" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Usar estas respostas" }));
    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: ["message-templates"] }));
    expect(h.criar.mock.calls[0]![0]).toHaveLength(6);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("com respostas: não convida", () => {
    h.lista = [{ id: "1", title: "Oi", body: "Oi", shortcut: null, owner_user_id: null }];
    tela();
    expect(convite()).toBeNull();
  });

  it("quem não pode criar para a empresa não vê o convite", () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <TemplatesClient canShare={false} currentUserId="u1" />
      </QueryClientProvider>,
    );
    expect(container).toBeTruthy();
    expect(convite()).toBeNull();
  });

  it("lista que não carregou não é lista vazia", () => {
    h.lista = undefined;
    tela();
    expect(convite()).toBeNull();
  });
});
