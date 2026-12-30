import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type * as ReactNS from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O RASCUNHO FICA NA CONVERSA ONDE FOI DIGITADO, EM TODA TROCA (#5588).
 *
 * Antes, o MESMO composer seguia montado ao trocar de conversa: o texto escrito
 * para um contato ficava pronto para sair para o seguinte. A sonda tem o mesmo
 * mecanismo do real (`useState` do valor inicial, lido pelo pai por
 * `guardarRascunho`), para o teste medir a remontagem e a devolução.
 */

const { ORG, CONV_A, CONV_B, linha } = vi.hoisted(() => {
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
  return { ORG, CONV_A, CONV_B, linha };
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
  const React = await vi.importActual<typeof ReactNS>("react");
  // SONDA com o mesmo mecanismo do real: o texto nasce de `useState` do valor
  // inicial (ou do rascunho guardado) e o pai o lê pelo `guardarRascunho`.
  const Composer = React.forwardRef(function Composer(
    { conversationId, initialDraft = "", rascunhoGuardado = null }: {
      conversationId: string;
      initialDraft?: string;
      rascunhoGuardado?: { texto: string; outroModo?: { texto: string } } | null;
    },
    ref: ReactNS.Ref<unknown>,
  ) {
    const [texto, setTexto] = React.useState(rascunhoGuardado?.texto ?? initialDraft);
    const [nota, setNota] = React.useState(rascunhoGuardado?.outroModo?.texto ?? "");
    React.useImperativeHandle(ref, () => ({
      focus: () => {},
      guardarRascunho: () => ({
        texto, arquivos: [], legenda: null, modo: "reply", modoDosArquivos: "reply",
        mencoes: [], cursor: texto.length, sugestaoUsada: false,
        outroModo: { texto: nota, mencoes: [] },
      }),
    }));
    return (
      <>
      <input data-testid="nota" value={nota} onChange={(e) => setNota(e.target.value)} />
      <textarea
        aria-label="Resposta"
        data-testid="composer"
        data-conversa={conversationId}
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
      />
      </>
    );
  });
  return { Composer };
});
vi.mock("@/components/inbox/ConversationHeader", () => ({ ConversationHeader: () => null }));
vi.mock("@/components/inbox/RetentionNotice", () => ({ RetentionNotice: () => null }));
vi.mock("@/components/inbox/InboxKeyboardShortcuts", () => ({ InboxKeyboardShortcuts: () => null }));
vi.mock("@/components/inbox/ShortcutsHelpDialog", () => ({ ShortcutsHelpDialog: () => null }));
vi.mock("@/components/inbox/JanelaFechadaAviso", () => ({ JanelaFechadaAviso: () => null }));

import { InboxLayout } from "@/components/inbox/InboxLayout";

describe("rascunho fica na conversa onde foi digitado (#5588)", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", `/app/inbox?id=${CONV_A}`);
  });

  it("o texto de A não vai para o campo de B e volta quando A reabre", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <InboxLayout initialSelectedId={CONV_A} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_A));
    fireEvent.change(screen.getByTestId("composer"), { target: { value: "Rascunho de A" } });

    fireEvent.click(screen.getByRole("button", { name: "Abrir B" }));
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_B));
    expect(screen.getByTestId("composer")).toHaveValue("");
    fireEvent.change(screen.getByTestId("composer"), { target: { value: "Rascunho de B" } });

    fireEvent.click(screen.getByRole("button", { name: "Abrir A" }));
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_A));
    expect(screen.getByTestId("composer")).toHaveValue("Rascunho de A");

    fireEvent.click(screen.getByRole("button", { name: "Abrir B" }));
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_B));
    expect(screen.getByTestId("composer")).toHaveValue("Rascunho de B");
  });

  it("só com a nota interna guardada, ela fica na conversa dela e volta", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <InboxLayout initialSelectedId={CONV_A} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_A));
    fireEvent.change(screen.getByTestId("nota"), { target: { value: "segredo" } });
    fireEvent.click(screen.getByRole("button", { name: "Abrir B" }));
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_B));
    expect(screen.getByTestId("nota")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Abrir A" }));
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_A));
    expect(screen.getByTestId("nota")).toHaveValue("segredo");
  });

  it("rascunho apagado à mão não volta ao reabrir a conversa", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <InboxLayout initialSelectedId={CONV_A} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_A));
    fireEvent.change(screen.getByTestId("composer"), { target: { value: "Provisório" } });
    fireEvent.click(screen.getByRole("button", { name: "Abrir B" }));
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_B));
    fireEvent.click(screen.getByRole("button", { name: "Abrir A" }));
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_A));
    fireEvent.change(screen.getByTestId("composer"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Abrir B" }));
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_B));
    fireEvent.click(screen.getByRole("button", { name: "Abrir A" }));
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveAttribute("data-conversa", CONV_A));
    expect(screen.getByTestId("composer")).toHaveValue("");
  });
});
