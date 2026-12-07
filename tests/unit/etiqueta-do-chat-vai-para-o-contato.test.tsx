import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { CRMSidePanel } from "@/components/inbox/CRMSidePanel";

/**
 * "NO CHAT, A ETIQUETA VAI PARA O CONTATO" (decisão do dono do produto, 01/12/2026).
 *
 * No painel do chat a caixa de etiquetas ABERTA era a da conversa: quem marcava
 * "time interno" ali gravava só em `conversations.tags`, que nenhuma automação lê,
 * e precisava repetir no contato. Agora:
 *
 *   1. a caixa principal é a do CONTATO — marcar grava por
 *      `PATCH /api/v1/contacts/{id}` (é ela que emite `contact.tag_added`), e
 *      nenhum PATCH vai para a conversa;
 *   2. a caixa "Tags só desta conversa" saiu da lateral (decisão do dono do
 *      produto, 03/12/2026): a etiqueta posta no chat vai só para o contato.
 *
 * A fronteira interceptada é o `apiClient` (a rede), não os hooks do produto:
 * o que se prova é para qual rota a etiqueta vai.
 */

const ORG = "00000000-0000-4000-8000-0000000012aa";
const CONTATO = "c0000000-0000-4000-8000-000000001048";

const conversation = {
  id: "cv-1048",
  organization_id: ORG,
  contact_id: CONTATO,
  tags: ["so-daqui"],
  contacts: { id: CONTATO, display_name: "Fulana", name: null, phone_number: "5511999", tags: [] },
} as unknown as React.ComponentProps<typeof CRMSidePanel>["conversation"];

const get = vi.hoisted(() => vi.fn());
const patch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => get(...args),
    post: vi.fn(),
    patch: (...args: unknown[]) => patch(...args),
  },
}));
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({
  useDefaultPipeline: () => ({ data: null, isError: false }),
}));
// O bloco Carteira (agent+) lê a lista de membros, que não é o assunto daqui.
vi.mock("@/components/contacts/CartaoDaCarteira", () => ({ CartaoDaCarteira: () => null }));
vi.mock("sonner",() => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  // "Registrar evento" do Histórico pede negocios.registrar; aqui fica fora.
  usePermission: () => false,
  useAuth: () => ({ user: { support: null }, activeOrg: { id: ORG, role: "agent" } }),
}));

beforeEach(() => {
  get.mockReset();
  patch.mockReset();
  patch.mockResolvedValue({ data: {} });
  get.mockImplementation(async (url?: string) => {
    const u = url ?? "";
    if (u.startsWith("/api/v1/tags/para-escolher")) {
      return { data: [{ tag: "time interno", cor: null, grupo: null }] };
    }
    if (u.startsWith("/api/v1/conversation-tags")) return { data: [] };
    return { data: { leads: [], orders: [], activities: [], demandas: [], fatos: [], historico: [] } };
  });
});

function montar() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CRMSidePanel conversation={conversation} />
    </QueryClientProvider>,
  );
}

describe("painel do chat — a etiqueta principal é do contato", () => {
  it("marcar na caixa principal grava no CONTATO, e nada vai para a conversa", async () => {
    const user = userEvent.setup();
    montar();

    const secao = await screen.findByTestId("inbox-tags-do-contato");
    expect(
      within(secao).getByText("Valem para a pessoa em todas as conversas e disparam as automações."),
    ).toBeTruthy();

    await user.click(within(secao).getByRole("button", { name: "Tags do contato" }));
    const opcao = await within(secao).findByRole("checkbox", { name: /time interno/ });
    await user.click(opcao);

    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith(`/api/v1/contacts/${CONTATO}`, { tags: ["time interno"] });
    expect(patch.mock.calls.some(([url]) => String(url).includes("/conversations"))).toBe(false);
  });

  it("a lateral não tem mais a caixa 'Tags só desta conversa': a etiqueta só vai para o contato", async () => {
    montar();

    // A caixa do contato é a única caixa de etiquetas da lateral.
    await screen.findByTestId("inbox-tags-do-contato");
    expect(screen.queryByTestId("inbox-tags-so-da-conversa")).toBeNull();
    expect(screen.queryByText(/Tags só desta conversa/)).toBeNull();
    expect(screen.queryByRole("textbox", { hidden: true, name: "Adicionar tag à conversa" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Tags da conversa" })).toBeNull();
    expect(screen.queryByText("so-daqui")).toBeNull();
    expect(patch.mock.calls.some(([url]) => String(url).includes("/conversations"))).toBe(false);
  });
});
