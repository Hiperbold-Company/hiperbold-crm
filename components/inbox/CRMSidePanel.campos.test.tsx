/**
 * CAMPOS DO NEGÓCIO no painel da conversa (oficial #6871).
 *
 * O resumo é relido com o painel aberto (outra pessoa, o agente, o próprio
 * salvar). Os campos acompanham o dado novo sem apagar o que está sendo
 * digitado, e o salvar leva só o que foi mudado.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";

const ORG = "00000000-0000-4000-8000-0000000005bb";
const CONTATO = "c0000000-0000-4000-8000-0000000000b1";
const OUTRO_CONTATO = "c0000000-0000-4000-8000-0000000000b2";

const cenario = vi.hoisted(() => ({
  papel: "agent" as string,
  suporte: null as null | { access_mode: string },
  campos: {} as Record<string, unknown>,
  patch: vi.fn(),
  resumoFalha: false,
  get: vi.fn(),
}));

vi.mock("@/components/inbox/TarefasDaDemanda", () => ({ TarefasDaDemanda: () => null }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { id: "u-eu", role: cenario.papel, support: cenario.suporte, is_platform_admin: false },
    activeOrg: { orgId: ORG, name: "Org", role: cenario.papel },
  }),
  useActiveOrg: () => ({ orgId: ORG, name: "Org", role: cenario.papel }),
  usePermission: () => true,
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => cenario.get(...args),
    post: vi.fn(),
    patch: (...args: unknown[]) => cenario.patch(...args),
    delete: vi.fn(),
  },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/inbox",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({
  useDefaultPipeline: () => ({ data: null, isError: false, isLoading: false }),
}));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useUpdateConversationTags: () => ({ mutate: vi.fn(), isPending: false }),
  useConversationTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useUpdateContact", () => ({
  useUpdateContact: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/contacts/RoteirosDoContato", () => ({ RoteirosDoContato: () => null }));
vi.mock("@/components/contacts/CartaoDaCarteira", () => ({ CartaoDaCarteira: () => null }));

import { CRMSidePanel } from "@/components/inbox/CRMSidePanel";

function conversaDe(contactId: string, nome: string, dono: string | null) {
  return {
    id: `cv-${contactId}`,
    organization_id: ORG,
    contact_id: contactId,
    channel_session_id: "cs-1",
    status: "open",
    tags: [],
    assigned_to_user_id: dono,
    bot_silenced_until: null,
    service_revision: 1,
    current_demanda_id: null,
    last_inbound_at: "2026-11-14T12:00:00Z",
    unread_count_for_assignee: 0,
    channel_sessions: null,
    contacts: {
      id: contactId,
      display_name: nome,
      name: null,
      phone_number: "5585999998888",
      tags: [],
      is_anonymized: false,
    },
  } as unknown as ConversationWithContact;
}

cenario.get.mockImplementation(async (url?: string) => {
  if (String(url ?? "").includes("crm-summary")) {
    // Mesmo funil nos três negócios: só o id separa um formulário do outro.
    const negocio = (id: string, campos: Record<string, unknown>) => ({
      id,
      title: `Negócio ${id}`,
      status: "open",
      value_cents: 150000,
      currency: "BRL",
      updated_at: "2026-11-14T12:00:00Z",
      pipeline_id: "p-1",
      custom_fields: { ...campos },
      field_defs: [
        { key: "origem", label: "Origem", type: "text" },
        { key: "porte", label: "Porte", type: "text" },
      ],
    });
    return {
      data: {
        leads: String(url).includes(OUTRO_CONTATO)
          ? [negocio("lead-3", { origem: "loja", porte: "médio" })]
          : [negocio("lead-1", cenario.campos), negocio("lead-2", { origem: "evento", porte: "micro" })],
        orders: [],
        activities: [],
        demandas: [],
        fatos: [],
        historico: [],
        recusa_de_ofertas: null,
      },
    };
  }
  return { data: [] };
});

beforeEach(() => {
  cenario.campos = { origem: "site", porte: "pequeno" };
  cenario.patch.mockReset().mockResolvedValue({ data: {} });
});

const campo = (rotulo: string) => screen.getByRole("textbox", { name: new RegExp(rotulo) }) as HTMLInputElement;

describe("campos do negócio no painel · releitura com o painel aberto", () => {
  it("acompanha o dado relido, preserva o que está sendo digitado e salva só o que mudou", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tela = (dono: string | null) => (
      <QueryClientProvider client={qc}>
        <CRMSidePanel conversation={conversaDe(CONTATO, "Oficina do Zé", dono)} />
      </QueryClientProvider>
    );
    const painel = render(tela(null));
    await screen.findByDisplayValue("pequeno");
    fireEvent.change(campo("Origem"), { target: { value: "indicação" } });

    cenario.campos = { origem: "anúncio", porte: "grande" };
    painel.rerender(tela("u-outro"));

    await waitFor(() => expect(campo("Porte").value).toBe("grande"));
    expect(campo("Origem").value).toBe("indicação");

    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(cenario.patch).toHaveBeenCalled());
    expect(cenario.patch.mock.calls[0]![1]).toEqual({ custom_fields: { origem: "indicação" } });
  });

  it("o rascunho aberto não passa para outro negócio nem para outro contato", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tela = (contato: string) => (
      <QueryClientProvider client={qc}>
        <CRMSidePanel conversation={conversaDe(contato, "Cliente", null)} />
      </QueryClientProvider>
    );
    const salvar = async () => {
      cenario.patch.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(cenario.patch).toHaveBeenCalled());
      return cenario.patch.mock.calls[0]!;
    };
    const painel = render(tela(CONTATO));
    await screen.findByDisplayValue("pequeno");

    fireEvent.change(campo("Origem"), { target: { value: "indicação" } });
    fireEvent.click(screen.getByTestId("inbox-lead-lead-2"));
    expect(campo("Origem").value).toBe("evento");
    const [urlDoSegundo, corpoDoSegundo] = await salvar();
    expect(urlDoSegundo).toContain("lead-2");
    expect(corpoDoSegundo).toEqual({ custom_fields: {} });

    fireEvent.change(campo("Origem"), { target: { value: "parceria" } });
    painel.rerender(tela(OUTRO_CONTATO));
    await screen.findByDisplayValue("médio");
    expect(campo("Origem").value).toBe("loja");
    fireEvent.change(campo("Porte"), { target: { value: "grande" } });
    const [urlDoOutro, corpoDoOutro] = await salvar();
    expect(urlDoOutro).toContain("lead-3");
    expect(corpoDoOutro).toEqual({ custom_fields: { porte: "grande" } });
  });
});
