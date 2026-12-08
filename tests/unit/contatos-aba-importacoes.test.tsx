/**
 * Aba "Importações" de Contatos (novo visual): aparece e some pela permissão
 * `contatos.importar`, lista o histórico e tem estado vazio legível.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ContactsListClient } from "@/app/app/contacts/_client";

let podeImportar = true;
let redesign = true;
let lotes: unknown[] = [];

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ orgId: "org-1", role: "viewer", cliente_pela_agenda: false }),
  usePermission: (chave: string) => (chave === "contatos.importar" ? podeImportar : true),
  useUser: () => ({ id: "u-1" }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  // Hiperbold: os filtros da tela moram na URL.
  usePathname: () => "/app/contacts",
  useSearchParams: () => new URLSearchParams(),
}));
// Hiperbold: contagem do filtro, opções dos filtros avançados e colunas escolhidas vêm do
// servidor; aqui ficam paradas, sem rede.
vi.mock("@/hooks/contacts/useContactCount", () => ({ useContactCount: () => ({ data: 2 }) }));
vi.mock("@/hooks/contacts/useContactFilterOptions", () => ({
  useContactFilterOptions: () => ({ data: undefined }),
}));
vi.mock("@/hooks/contacts/useColunasDeContatos", async () => {
  const { COLUNAS_PADRAO } = await import("@/lib/contacts/colunas-da-lista");
  return { useColunasDeContatos: () => ({ colunas: [...COLUNAS_PADRAO] }) };
});
vi.mock("@/components/contacts/SyncPhoneContactsDialog", () => ({ SyncPhoneContactsDialog: () => null }));
vi.mock("@/components/channels/SeletorDeCanalParaConversa", () => ({
  useConversaNovaComEscolhaDeCanal: () => ({ iniciarConversa: vi.fn(), abrindo: false, seletor: null }),
}));
vi.mock("@/components/contacts/EditContactDialog", () => ({ EditContactDialog: () => null }));
vi.mock("@/components/contacts/NewContactDialog", () => ({ NewContactDialog: () => null }));
vi.mock("@/components/contacts/ImportContactsDialog", () => ({ ImportContactsDialog: () => null }));
vi.mock("@/components/contacts/MergeDialog", () => ({ MergeDialog: () => null }));

vi.mock("@/lib/redesign/contexto", () => ({ useRedesign: () => redesign }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(async () => ({ data: lotes })) },
}));
vi.mock("@/hooks/contacts/useContactList", () => ({
  useContactList: () => ({ isLoading: false, isError: false, data: { pages: [{ data: [] }] }, hasNextPage: false }),
}));

function renderLista() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ContactsListClient />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  podeImportar = true;
  redesign = true;
  lotes = [];
});

describe("aba Importações de Contatos", () => {
  it("quem pode importar, no novo visual, vê a aba — e o estado vazio é legível", async () => {
    const user = userEvent.setup();
    renderLista();
    await user.click(screen.getByRole("tab", { name: "Importações" }));
    expect(await screen.findByText("Nenhuma importação ainda")).toBeInTheDocument();
  });

  it("lista arquivo, contadores e quem importou", async () => {
    lotes = [
      {
        id: "l1", filename: "clientes.csv", status: "completed", total_rows: 10,
        successful_rows: 7, failed_rows: 2, conflict_rows: 1,
        created_at: "2026-12-01T10:00:00Z", completed_at: null, created_by_name: "Ana Souza",
      },
    ];
    const user = userEvent.setup();
    renderLista();
    await user.click(screen.getByRole("tab", { name: "Importações" }));
    const linha = (await screen.findByTestId("importacao-linha")).textContent ?? "";
    expect(linha).toContain("clientes.csv");
    expect(linha).toContain("Ana Souza");
    expect(linha).toContain("Concluída");
    expect(linha).toMatch(/10.*7.*2.*1/);
  });

  it("sem contatos.importar a aba não existe", () => {
    podeImportar = false;
    renderLista();
    expect(screen.queryByRole("tab", { name: "Importações" })).toBeNull();
  });

  it("com o novo visual desligado a aba não existe", () => {
    redesign = false;
    renderLista();
    expect(screen.queryByRole("tab", { name: "Importações" })).toBeNull();
  });
});
