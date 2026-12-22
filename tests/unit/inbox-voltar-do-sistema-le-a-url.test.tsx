import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type * as ReactNS from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O VOLTAR DO SISTEMA FECHA A CONVERSA MESMO QUANDO O NEXT NÃO ACOMPANHOU (A-5).
 *
 * Abrir pela lista faz `pushState` com `?id=`, e o Next só fica sabendo por um
 * RESTORE assíncrono. No CI de 14/12/2026 o `useSearchParams` ficou para trás:
 * o gesto de voltar tirou o `id` da URL e a conversa continuou na tela. Aqui o
 * `useSearchParams` é CONGELADO na URL de entrada — o pior caso — e o voltar
 * tem de fechar a conversa assim mesmo, lendo a URL.
 */

const { ORG, CONV_A, CONV_B, linha, CONGELADA } = vi.hoisted(() => {
  const CONGELADA = new URLSearchParams("filter=all");
  const ORG = "00000000-0000-4000-8000-0000000004aa";
  const CONV_A = "00000000-0000-4000-8000-0000000004a1";
  const CONV_B = "00000000-0000-4000-8000-0000000004b1";
  const linha = (id: string) => ({
    id,
    organization_id: ORG,
    contact_id: `${id.slice(0, -2)}c1`,
    status: "open",
    tags: [],
    contacts: { id: `${id.slice(0, -2)}c1`, display_name: id, name: null, phone_number: "+5511900000000", tags: [] },
  });
  return { ORG, CONV_A, CONV_B, linha, CONGELADA };
});

const get = vi.fn(async (bruta?: string): Promise<unknown> => {
  const url = bruta ?? "";
  if (url.startsWith("/api/v1/conversations?")) return new Promise(() => {});
  if (url === `/api/v1/conversations/${CONV_A}`) return { data: linha(CONV_A) };
  if (url === `/api/v1/conversations/${CONV_B}`) return { data: linha(CONV_B) };
  if (url === "/api/v1/ai/automatico-ativo") return { data: { ativo: false } };
  return { data: [] };
});

vi.mock("@/lib/api/client", () => ({ apiClient: { get: (url: string) => get(url) } }));
// As duas conversas JÁ estão na lista, como no uso real: a troca é instantânea
// e o composer não desmonta entre uma e outra. Com a lista vazia, a busca por id
// desmontaria o composer no meio da troca e o caso passaria sem a correção.
const LISTA = { data: { pages: [{ data: [linha(CONV_A), linha(CONV_B)] }] }, realtimeStatus: "ok" };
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
  useSearchParams: () => CONGELADA,
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "u-1", role: "admin" }, activeOrg: { orgId: ORG } }),
  usePermission: () => true,
}));
vi.mock("@/hooks/inbox/useMarkAsRead", () => ({ useMarkAsRead: () => undefined }));
vi.mock("@/hooks/inbox/useClaimConversation", () => ({
  useClaimConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useCloseConversation", () => ({
  useCloseConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/inbox/CRMSidePanel", () => ({ CRMSidePanel: () => null }));
vi.mock("@/components/inbox/ConversationList", () => ({
  ConversationList: ({ onSelect }: { onSelect: (id: string) => void }) => (
    <>
      <button onClick={() => onSelect(CONV_A)}>Abrir A</button>
      <button onClick={() => onSelect(CONV_B)}>Abrir B</button>
    </>
  ),
}));
vi.mock("@/components/inbox/InboxFilters", () => ({ InboxFilters: () => null }));
vi.mock("@/components/inbox/ChatThread", () => ({ ChatThread: () => null }));
vi.mock("@/components/inbox/Composer", async () => {
  const { useState } = await vi.importActual<typeof ReactNS>("react");
  function Composer({
    conversationId,
    initialDraft = "",
    rascunho = null,
  }: {
    conversationId: string;
    initialDraft?: string;
    rascunho?: unknown;
  }) {
    const [texto] = useState(initialDraft);
    return (
      <div data-testid="composer" data-conversa={conversationId} data-faixa={rascunho ? "sim" : "nao"}>
        {texto}
      </div>
    );
  }
  return { Composer };
});
vi.mock("@/components/inbox/ConversationHeader", () => ({ ConversationHeader: () => null }));
vi.mock("@/components/inbox/RetentionNotice", () => ({ RetentionNotice: () => null }));
vi.mock("@/components/inbox/InboxKeyboardShortcuts", () => ({ InboxKeyboardShortcuts: () => null }));
vi.mock("@/components/inbox/ShortcutsHelpDialog", () => ({ ShortcutsHelpDialog: () => null }));
vi.mock("@/components/inbox/JanelaFechadaAviso", () => ({ JanelaFechadaAviso: () => null }));

import { InboxLayout } from "@/components/inbox/InboxLayout";

describe("voltar do sistema com o useSearchParams atrasado", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/app/inbox?filter=all");
  });

  it("abre pela lista, o voltar tira o id da URL e a conversa fecha", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <InboxLayout />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("composer")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Abrir A" }));
    // Controle positivo: a conversa abriu e a URL ganhou o id.
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_A));
    expect(window.location.search).toContain(`id=${CONV_A}`);

    // O gesto do sistema: a entrada anterior (sem id) volta e o navegador avisa.
    act(() => {
      window.history.replaceState(null, "", "/app/inbox?filter=all");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() => expect(screen.queryByTestId("composer")).toBeNull());
  });

  it("um popstate que não muda o id não fecha a conversa aberta", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <InboxLayout />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Abrir B" }));
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_B));
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_B);
  });
});
