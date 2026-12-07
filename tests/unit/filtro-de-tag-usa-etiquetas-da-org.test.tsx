/**
 * O filtro de Tag da lista de Contatos oferece as etiquetas em uso na
 * ORGANIZAÇÃO (a mesma fonte do Inbox), não só as da página carregada. Antes,
 * quando nenhum contato da primeira página tinha etiqueta, o botão ficava
 * desativado (patch 2.10.5, relatado pelo dono na CBEXS).
 */
let vocabulario: string[] = [];

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ContactsListClient } from "@/app/app/contacts/_client";
import type { Contact } from "@/lib/types/contacts";


vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ orgId: "org-1", role: "viewer", cliente_pela_agenda: false }),
  usePermission: () => true,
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

const CONTATO = {
  id: "c-1",
  organization_id: "org-1",
  name: "Joana Prado",
  display_name: null,
  email: null,
  email_normalized: null,
  phone_number: null,
  cpf_hash: null,
  birthdate: null,
  is_blocked: false,
  is_personal: false,
  blocked_reason: null,
  is_anonymized: false,
  anonymized_at: null,
  is_merged_into: null,
  merged_at: null,
  consent: {},
  tags: [],
  source: "manual",
  source_metadata: {},
  custom_fields: {},
  created_at: "2026-01-01T10:00:00.000Z",
  updated_at: "2026-01-01T10:00:00.000Z",
  last_activity_at: null,
  first_service_at: null,
  ai_opt_out: false,
} satisfies Contact;

vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: vocabulario }),
}));
vi.mock("@/hooks/contacts/useContactList", () => ({
  useContactList: () => ({
    isLoading: false,
    isError: false,
    data: { pages: [{ data: [CONTATO, { ...CONTATO, id: "c-2", name: "Rui Lima" }] }] },
    hasNextPage: false,
  }),
}));

function renderLista() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ContactsListClient />
    </QueryClientProvider>,
  );
}

const botaoDeTag = () => screen.getAllByRole("button", { name: /^Tag: todas/ })[0];

describe("filtro de Tag da lista de contatos", () => {
  it("com etiquetas em uso na organização, o filtro fica ativo mesmo sem etiqueta na página", () => {
    vocabulario = ["associado", "lead-quente"];
    renderLista();
    expect(botaoDeTag()).not.toBeDisabled();
  });

  it("sem etiqueta nenhuma na organização nem na página, o filtro fica desativado", () => {
    vocabulario = [];
    renderLista();
    expect(botaoDeTag()).toBeDisabled();
  });
});
