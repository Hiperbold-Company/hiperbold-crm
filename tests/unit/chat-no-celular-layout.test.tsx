import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A CONVERSA NO CELULAR, vista do layout: o caminho de volta existe mesmo quando
 * a conversa não carregou, e a ficha abre pelo nome do cliente, com o foco de
 * volta nele ao fechar. O cabeçalho é o de verdade; o fio e o campo são dublês.
 */

const { ORG, CONV_A, NAO_CARREGA, linha } = vi.hoisted(() => {
  const ORG = "00000000-0000-4000-8000-0000000005aa";
  const CONV_A = "00000000-0000-4000-8000-0000000005a1";
  const NAO_CARREGA = "00000000-0000-4000-8000-0000000005b1";
  const linha = (id: string) => ({
    id,
    organization_id: ORG,
    contact_id: `${id.slice(0, -2)}c1`,
    status: "open",
    tags: [],
    contacts: { id: `${id.slice(0, -2)}c1`, display_name: id, name: null, phone_number: "+5511900000000", tags: [] },
  });
  return { ORG, CONV_A, NAO_CARREGA, linha };
});

const get = vi.fn(async (bruta?: string): Promise<unknown> => {
  const url = bruta ?? "";
  if (url.startsWith("/api/v1/conversations?")) return new Promise(() => {});
  if (url === `/api/v1/conversations/${CONV_A}`) return { data: linha(CONV_A) };
  if (url === `/api/v1/conversations/${NAO_CARREGA}`) return new Promise(() => {});
  if (url === "/api/v1/ai/automatico-ativo") return { data: { ativo: false } };
  return { data: [] };
});

vi.mock("@/lib/api/client", () => ({ apiClient: { get: (url: string) => get(url) } }));
const LISTA = { data: { pages: [{ data: [linha(CONV_A)] }] }, realtimeStatus: "ok" };
vi.mock("@/hooks/inbox/useConversationsRealtime", () => ({ useConversationsRealtime: () => LISTA, useContatosDaBusca: () => ({}) }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/lib/supabase/browser", () => ({
  prepareRealtimeAuthentication: vi.fn().mockResolvedValue(undefined),
  createClient: () => ({
    channel: () => ({ on: () => ({ subscribe: () => ({}) }), subscribe: () => ({}) }),
    removeChannel: () => {},
  }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/inbox",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "u-1", role: "admin" }, activeOrg: { orgId: ORG } }),
  usePermission: () => true,
}));
vi.mock("@/hooks/inbox/useMarkAsRead", () => ({ useMarkAsRead: () => undefined }));
vi.mock("@/components/inbox/CRMSidePanel", () => ({ CRMSidePanel: () => <p>Dados do contato</p> }));
vi.mock("@/components/inbox/ConversationList", () => ({
  ConversationList: ({ onSelect }: { onSelect: (id: string) => void }) => (
    <>
      <button onClick={() => onSelect(CONV_A)}>Abrir A</button>
    </>
  ),
}));
vi.mock("@/components/inbox/InboxFilters", () => ({ InboxFilters: () => null }));
vi.mock("@/components/inbox/ChatThread", () => ({
  ChatThread: ({ conversationId, searchTerm = "" }: { conversationId: string; searchTerm?: string }) => (
    <div data-testid="fio" data-conversa={conversationId} data-termo={searchTerm} />
  ),
}));
vi.mock("@/components/inbox/Composer", () => ({ Composer: () => null }));
vi.mock("@/hooks/voice/useVoiceSessionStatus", () => ({ useVoiceSessionStatus: () => ({ data: null }) }));
vi.mock("@/components/voice/VoiceCallContext", () => ({ useVoiceCall: () => ({ call: null, startCall: vi.fn() }) }));
vi.mock("@/components/inbox/RetentionNotice", () => ({ RetentionNotice: () => null }));
vi.mock("@/components/inbox/InboxKeyboardShortcuts", () => ({ InboxKeyboardShortcuts: () => null }));
vi.mock("@/components/inbox/ShortcutsHelpDialog", () => ({ ShortcutsHelpDialog: () => null }));
vi.mock("@/components/inbox/JanelaFechadaAviso", () => ({ JanelaFechadaAviso: () => null }));

import { InboxLayout } from "@/components/inbox/InboxLayout";

function montar(id: string) {
  window.history.replaceState(null, "", `/app/inbox?id=${id}`);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <InboxLayout initialSelectedId={id} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q === "(max-width: 767px)",
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("conversa no celular", () => {
  it("sem a conversa carregada, voltar é a única saída e leva à lista", async () => {
    montar(NAO_CARREGA);
    expect(screen.queryByRole("heading", { level: 2, name: /Ficha do contato/ })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Conversas" }));
    expect(window.location.search).not.toContain("id=");
  });

  it("carregada, há um voltar só e a ficha abre pelo nome", async () => {
    montar(CONV_A);
    const nome = await screen.findByRole("button", { name: /· Ficha do contato$/ });
    expect(screen.getAllByRole("button", { name: "Conversas" })).toHaveLength(1);
    fireEvent.click(nome);
    const ficha = await screen.findByRole("dialog", { name: "Ficha do contato" });
    expect(ficha).toHaveTextContent("Dados do contato");
    fireEvent.click(within(ficha).getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(nome).toHaveFocus());
  });

  it("a busca abre pela folha com o foco no campo, e o Esc devolve o foco ao ⋮", async () => {
    montar(CONV_A);
    const mais = await screen.findByRole("button", { name: "Mais ações" });
    fireEvent.click(mais);
    fireEvent.click(within(await screen.findByTestId("folha-de-acoes")).getByRole("button", { name: "Buscar nesta conversa" }));
    const campo = await screen.findByRole("searchbox", { name: "Buscar nas mensagens carregadas" });
    // A devolução do foco da folha é agendada: esperar passar prova que ela não rouba.
    await new Promise((r) => setTimeout(r, 20));
    expect(campo).toHaveFocus();
    fireEvent.keyDown(campo, { key: "Escape" });
    expect(mais).toHaveFocus();
  });
});
