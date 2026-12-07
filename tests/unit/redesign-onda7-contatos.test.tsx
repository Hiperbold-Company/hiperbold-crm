/**
 * CONTATOS NA ONDA 7 — igual ao protótipo v49 (Contatos.dc.html):
 * subtítulo "Todas as pessoas…", botão "Importar", filtros enxutos (Só
 * clientes, Tag, Origem) com o resto em "Mais filtros", "Personalizar colunas"
 * na linha dos filtros, colunas Nome/Telefone/E-mail/Tags/Origem/Última
 * atividade para quem não personalizou, bolinha de não lida e paginação
 * Anterior/Próxima no rodapé.
 *
 * Desligada, o HTML de sempre: o retrato inteiro mora em
 * `redesign-onda3-contatos.test.tsx` (snapshot), que segue verde sem mudar.
 *
 * NÃO prova a aparência: jsdom não pinta.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContactsListClient } from "@/app/app/contacts/_client";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import type { Contact } from "@/lib/types/contacts";

const h = vi.hoisted(() => ({ replace: vi.fn(), colunas: null as string[] | null }));

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ orgId: "org-1", name: "Loja", role: "admin", cliente_pela_agenda: true }),
  useAuth: () => ({
    user: { id: "u-1", is_platform_admin: false, support: null },
    activeOrg: { orgId: "org-1", name: "Loja", role: "admin", cliente_pela_agenda: true },
  }),
  usePermission: () => true,
  useUser: () => ({ id: "u-1" }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useTagDeIdioma: () => "pt-BR",
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: h.replace }),
  usePathname: () => "/app/contacts",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/contacts/useContactCount", () => ({ useContactCount: () => ({ data: 30 }) }));
vi.mock("@/hooks/contacts/useContactFilterOptions", () => ({
  useContactFilterOptions: () => ({ data: undefined }),
}));
vi.mock("@/hooks/contacts/useColunasDeContatos", async () => {
  const { COLUNAS_PADRAO } = await import("@/lib/contacts/colunas-da-lista");
  return {
    useColunasDeContatos: () => ({ colunas: h.colunas ?? [...COLUNAS_PADRAO], padrao: h.colunas === null }),
  };
});
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [], isLoading: false }),
}));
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
  email: "joana@exemplo.test",
  email_normalized: null,
  phone_number: "+5511999998888",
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
  tags: ["VIP"],
  source: "manual",
  source_metadata: {},
  custom_fields: {},
  created_at: "2026-01-01T10:00:00.000Z",
  updated_at: "2026-01-01T10:00:00.000Z",
  last_activity_at: null,
  first_service_at: null,
  ai_opt_out: false,
  conversa: { id: "cv-1", preview: null, last_message_at: null, unread: 2 },
} satisfies Contact;

// Duas páginas do cursor já carregadas: a tela mostra uma de cada vez.
vi.mock("@/hooks/contacts/useContactList", () => ({
  useContactList: () => ({
    isLoading: false,
    isError: false,
    data: {
      pages: [
        { data: [CONTATO] },
        { data: [{ ...CONTATO, id: "c-2", name: "Rui Lima", tags: [], conversa: undefined }] },
      ],
    },
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}));

function montar(ligado: boolean, ui: ReactNode = <ContactsListClient />) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProvedorDoRedesign ligado={ligado}>{ui}</ProvedorDoRedesign>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.replace.mockReset();
  h.colunas = null;
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Contatos — onda 7, chave DESLIGADA", () => {
  it("sem as peças do v49: subtítulo antigo, Importar CSV, sem paginação nem bolinha", () => {
    montar(false);
    expect(screen.getByText("Customer 360 — busque, filtre e gerencie contatos.")).toBeTruthy();
    expect(screen.queryByText("Só clientes")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Paginação" })).toBeNull();
    expect(document.querySelector("[data-nao-lida]")).toBeNull();
    // As duas páginas carregadas aparecem juntas, como sempre.
    expect(screen.getByText("Joana Prado")).toBeTruthy();
    expect(screen.getByText("Rui Lima")).toBeTruthy();
  });
});

describe("Contatos — onda 7, chave LIGADA", () => {
  it("cabeçalho: subtítulo do protótipo e botão Importar", () => {
    montar(true);
    expect(screen.getByText("Todas as pessoas que já falaram com a sua empresa, de qualquer canal.")).toBeTruthy();
    const cabecalho = document.querySelector('[data-rd-contatos="cabecalho"]') as HTMLElement;
    expect(within(cabecalho).getByRole("button", { name: "Importar" })).toBeTruthy();
    expect(within(cabecalho).getByRole("button", { name: "Novo contato" })).toBeTruthy();
  });

  it("filtros: Só clientes, Tag, Origem à vista; Pessoais e por página em 'Mais filtros'; Personalizar colunas", () => {
    montar(true);
    const filtros = document.querySelector('[data-rd-contatos="filtros"]') as HTMLElement;
    expect(within(filtros).getByRole("button", { name: "Só clientes" })).toBeTruthy();
    expect(within(filtros).getByRole("button", { name: "Tag: todas" })).toBeTruthy();
    expect(within(filtros).getByRole("button", { name: "Origem: todas" })).toBeTruthy();
    expect(within(filtros).getByRole("button", { name: "Personalizar colunas" })).toBeTruthy();
    const mais = filtros.querySelector('[data-rd-filtro="mais-filtros"]') as HTMLElement;
    expect(within(mais).getByRole("button", { name: "Pessoais" })).toBeTruthy();
    expect(within(mais).getByRole("button", { name: "25 por página" })).toBeTruthy();
  });

  it("acabamento: cabeçalho da tabela em caixa alta 11px/600 (regra no CSS)", () => {
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    expect(css).toMatch(/\[data-slot="table-head"\] button \{\s*font-size: 11px;\s*font-weight: 600;[^}]*text-transform: uppercase;\s*white-space: nowrap/);
  });

  it("Só clientes filtra pela etiqueta cliente (na URL)", () => {
    montar(true);
    fireEvent.click(screen.getByRole("button", { name: "Só clientes" }));
    expect(h.replace).toHaveBeenCalledWith("/app/contacts?tag=cliente", { scroll: false });
  });

  it("colunas do protótipo para quem não personalizou; a escolha de quem personalizou fica", () => {
    montar(true);
    const titulos = screen.getAllByRole("columnheader").map((c) => c.textContent?.trim()).filter(Boolean);
    expect(titulos).toEqual(["Nome", "Telefone", "Email", "Tags", "Origem", "Última atividade", "Ações"]);
    cleanup();
    h.colunas = ["nome", "status", "acoes"];
    montar(true);
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent?.trim()).filter(Boolean)).toEqual([
      "Nome",
      "Status",
      "Ações",
    ]);
  });

  it("bolinha de não lida na linha que tem mensagem sem ler", () => {
    montar(true);
    expect(document.querySelectorAll("[data-nao-lida]")).toHaveLength(1);
  });

  it("paginação: uma página por vez, 'Página 1 de 2 · 30 contatos', Próxima e Anterior", () => {
    montar(true);
    const nav = screen.getByRole("navigation", { name: "Paginação" });
    expect(within(nav).getByText("Página 1 de 2 · 30 contatos")).toBeTruthy();
    expect(screen.getByText("Joana Prado")).toBeTruthy();
    expect(screen.queryByText("Rui Lima")).toBeNull();
    expect(within(nav).getByRole("button", { name: "Página anterior" })).toBeDisabled();
    fireEvent.click(within(nav).getByRole("button", { name: "Próxima página" }));
    expect(screen.getByText("Rui Lima")).toBeTruthy();
    expect(screen.queryByText("Joana Prado")).toBeNull();
    expect(within(nav).getByText("Página 2 de 2 · 30 contatos")).toBeTruthy();
    fireEvent.click(within(nav).getByRole("button", { name: "Página anterior" }));
    expect(screen.getByText("Joana Prado")).toBeTruthy();
  });

  it("paginação: trocar a ordenação volta para a página 1", () => {
    montar(true);
    const nav = screen.getByRole("navigation", { name: "Paginação" });
    fireEvent.click(within(nav).getByRole("button", { name: "Próxima página" }));
    expect(within(nav).getByText("Página 2 de 2 · 30 contatos")).toBeTruthy();
    fireEvent.click(screen.getByRole("columnheader", { name: /Nome/ }).querySelector("button") as HTMLElement);
    expect(within(nav).getByText("Página 1 de 2 · 30 contatos")).toBeTruthy();
    expect(screen.getByText("Joana Prado")).toBeTruthy();
  });

  it("paginação: trocar de página limpa a seleção da página que saiu", () => {
    montar(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Joana Prado/ }));
    expect(screen.getByRole("checkbox", { name: /Joana Prado/ })).toBeChecked();
    const nav = screen.getByRole("navigation", { name: "Paginação" });
    fireEvent.click(within(nav).getByRole("button", { name: "Próxima página" }));
    fireEvent.click(within(nav).getByRole("button", { name: "Página anterior" }));
    expect(screen.getByRole("checkbox", { name: /Joana Prado/ })).not.toBeChecked();
  });
});
