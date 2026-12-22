import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";

/**
 * ASSUMIR A CONVERSA NÃO PODE ESVAZIAR A TELA.
 *
 * Com a Fila aberta, assumir tira a conversa da lista filtrada antes de a busca
 * única por id responder. Nesse intervalo a tela ficava sem conversa, desmontava
 * o painel do contato e ele voltava da aba escolhida (Negócio) para Resumo.
 * Pego pelo e2e `encerramento-atendimento`.
 */

const h = vi.hoisted(() => ({
  ORG: "00000000-0000-4000-8000-0000000000aa",
  CONVERSA: "00000000-0000-4000-8000-0000000000cc",
  lista: [] as unknown[],
  rejeitar: null as null | ((e: unknown) => void),
}));
const { ORG, CONVERSA } = h;
const linha = { id: CONVERSA, organization_id: ORG, status: "open", tags: [], contacts: null };

vi.mock("@/hooks/inbox/useConversationsRealtime", () => ({
  useContatosDaBusca: () => ({}),
  useConversationsRealtime: () => ({ data: { pages: [{ data: h.lista }] }, isLoading: false }),
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: async (url?: string) => {
      if (url === `/api/v1/conversations/${h.CONVERSA}`) {
        return new Promise((_, rejeitar) => (h.rejeitar = rejeitar));
      }
      if (url === "/api/v1/ai/automatico-ativo") return { data: { ativo: false } };
      if (url === "/api/v1/conversations/counts") return { data: {} };
      return { data: [] };
    },
  },
}));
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
vi.mock("@/hooks/inbox/useClaimConversation", () => ({
  useClaimConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useCloseConversation", () => ({
  useCloseConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));

/** A sonda guarda estado local: se o painel desmontar, a montagem muda. */
let montagens = 0;
vi.mock("@/components/inbox/CRMSidePanel", () => ({
  CRMSidePanel: ({ conversation }: { conversation: { id: string } | null }) =>
    conversation ? <Ficha id={conversation.id} /> : <div data-testid="painel">sem-conversa</div>,
}));
function Ficha({ id }: { id: string }) {
  const [montagem] = useState(() => ++montagens);
  return <div data-testid="painel">{`${id}#${montagem}`}</div>;
}
vi.mock("@/components/inbox/ConversationList", () => ({ ConversationList: () => null }));
vi.mock("@/components/inbox/InboxFilters", () => ({ InboxFilters: () => null }));
vi.mock("@/components/inbox/ChatThread", () => ({ ChatThread: () => null }));
vi.mock("@/components/inbox/Composer", () => ({ Composer: () => null }));
vi.mock("@/components/inbox/ConversationHeader", () => ({ ConversationHeader: () => null }));
vi.mock("@/components/inbox/RetentionNotice", () => ({ RetentionNotice: () => null }));
vi.mock("@/components/inbox/InboxKeyboardShortcuts", () => ({
  InboxKeyboardShortcuts: () => null,
}));
vi.mock("@/components/inbox/ShortcutsHelpDialog", () => ({ ShortcutsHelpDialog: () => null }));
vi.mock("@/components/inbox/JanelaFechadaAviso", () => ({ JanelaFechadaAviso: () => null }));

import { InboxLayout } from "@/components/inbox/InboxLayout";

describe("conversa aberta que sai da lista", () => {
  beforeEach(() => {
    montagens = 0;
    h.lista = [linha];
    h.rejeitar = null;
    window.history.replaceState(null, "", "/app/inbox");
  });

  it("segue na tela, sem remontar o painel, até a busca por id responder; 404 esvazia", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tela = () => (
      <QueryClientProvider client={qc}>
        <InboxLayout initialSelectedId={CONVERSA} />
      </QueryClientProvider>
    );
    const { rerender } = render(tela());
    const antes = screen.getByTestId("painel").textContent;
    expect(antes).toContain(CONVERSA);

    h.lista = [];
    rerender(tela());
    await waitFor(() => expect(h.rejeitar).not.toBeNull());
    expect(screen.getByTestId("painel").textContent).toBe(antes);

    // Fora do alcance de quem está olhando: a última leitura não pode sobreviver.
    await act(async () => h.rejeitar!(new ApiError(404, "not_found", undefined, "r-1")));
    await waitFor(() => expect(screen.getByTestId("painel").textContent).toBe("sem-conversa"));
  });
});
