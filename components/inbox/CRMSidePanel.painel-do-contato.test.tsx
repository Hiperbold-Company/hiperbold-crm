import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { CRMSidePanel } from "@/components/inbox/CRMSidePanel";

/**
 * O PAINEL "VER CONTATO" NÃO SOBREVIVE À TROCA DE CONVERSA (patch 2.10.2).
 *
 * A lateral fica montada enquanto quem atende troca de conversa. O painel
 * aberto na conversa A tinha de fechar ao ir para B — e não podia reabrir
 * sozinho ao voltar para A. O `PainelDoContato` é o real; só a ficha pesada
 * (`ContactDetailClient`) é substituída, e ela registra o id com que montou.
 */

const ORG = "00000000-0000-4000-8000-0000000012ac";

function conversaDe(id: string, contato: string, nome: string) {
  return {
    id,
    organization_id: ORG,
    contact_id: contato,
    tags: [],
    contacts: { id: contato, display_name: nome, name: null, phone_number: "5511999", tags: [] },
  } as unknown as React.ComponentProps<typeof CRMSidePanel>["conversation"];
}

const A = conversaDe("cv-a", "c0000000-0000-4000-8000-00000000000a", "Ana");
const B = conversaDe("cv-b", "c0000000-0000-4000-8000-00000000000b", "Bruno");

vi.mock("@/app/app/contacts/[id]/_client", () => ({
  ContactDetailClient: ({ contactId }: { contactId: string }) => (
    <div data-testid="ficha-dublê">{contactId}</div>
  ),
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: async (url?: string) =>
      String(url ?? "").includes("/crm-summary")
        ? { data: { leads: [], orders: [], activities: [], demandas: [], fatos: [], historico: [] } }
        : { data: [] },
    post: vi.fn(),
    patch: vi.fn(),
  },
}));
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({
  useDefaultPipeline: () => ({ data: null, isError: false }),
}));
vi.mock("@/components/contacts/CartaoDaCarteira", () => ({ CartaoDaCarteira: () => null }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  // O botão "Registrar evento" do Histórico pede lead.activity.log; aqui ele fica fora.
  usePermission: () => false,
  useAuth: () => ({ user: { support: null }, activeOrg: { id: ORG, role: "agent" } }),
}));

let qc: QueryClient;
beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

const comProvedor = (conversation: React.ComponentProps<typeof CRMSidePanel>["conversation"]) => (
  <QueryClientProvider client={qc}>
    <CRMSidePanel conversation={conversation} />
  </QueryClientProvider>
);

describe("lateral do chat — painel do contato e troca de conversa", () => {
  it("abre na conversa A com a ficha de A", async () => {
    const user = userEvent.setup();
    render(comProvedor(A));
    await user.click(screen.getAllByTestId("ver-contato")[0]!);
    expect(await screen.findByTestId("painel-do-contato")).toBeTruthy();
    expect((await screen.findByTestId("ficha-dublê")).textContent).toBe(A!.contacts!.id);
  });

  it("A → B fecha o painel, e B → A não o reabre sem clique", async () => {
    const user = userEvent.setup();
    const { rerender } = render(comProvedor(A));
    await user.click(screen.getAllByTestId("ver-contato")[0]!);
    expect(await screen.findByTestId("painel-do-contato")).toBeTruthy();

    rerender(comProvedor(B));
    await waitFor(() => expect(screen.queryByTestId("painel-do-contato")).toBeNull());

    rerender(comProvedor(A));
    // Dá ao React a chance de reabrir, se fosse reabrir.
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("painel-do-contato")).toBeNull();
    expect(screen.queryByTestId("ficha-dublê")).toBeNull();
  });

  it("fechar o painel pede a releitura das conversas (cabeçalho e lateral)", async () => {
    const user = userEvent.setup();
    const invalidar = vi.spyOn(qc, "invalidateQueries");
    render(comProvedor(A));
    await user.click(screen.getAllByTestId("ver-contato")[0]!);
    await screen.findByTestId("painel-do-contato");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("painel-do-contato")).toBeNull());
    await waitFor(() =>
      expect(invalidar).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ["conversations"] })),
    );
    expect(invalidar).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ["conversation"] }));
  });
});
