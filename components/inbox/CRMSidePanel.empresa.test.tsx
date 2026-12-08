import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { CRMSidePanel } from "@/components/inbox/CRMSidePanel";

/**
 * "SOBRE A EMPRESA" (patch 2.10.2 + "Buscar dados da empresa", 04/12/2026).
 *
 * O bloco:
 *   - não aparece enquanto o resumo carrega (o esqueleto surgia e sumia em
 *     toda conversa);
 *   - sem dado, aparece com o botão "Buscar dados da empresa" — salvo para
 *     contato anonimizado, em que não aparece;
 *   - aparece com dado, e aparece com erro, com "Tentar novamente".
 *
 * A fronteira interceptada é o `apiClient` (a rede), não o componente.
 */

const ORG = "00000000-0000-4000-8000-0000000012ab";
const CONTATO = "c0000000-0000-4000-8000-000000002010";

const conversation = {
  id: "cv-2010",
  organization_id: ORG,
  contact_id: CONTATO,
  tags: [],
  contacts: { id: CONTATO, display_name: "Fulana", name: null, phone_number: "5511999", tags: [] },
} as unknown as React.ComponentProps<typeof CRMSidePanel>["conversation"];

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => get(...args),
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

const RESUMO_VAZIO = { leads: [], orders: [], activities: [], demandas: [], fatos: [], historico: [] };
const EMPRESA = {
  name: "Padaria Pão Quente",
  category: "Padaria",
  address: null,
  website: null,
  maps_url: null,
  rating: null,
  reviews: null,
  emails: [],
  socials: [],
  collected_at: "2026-11-30T12:00:00.000Z",
};

let resumo: () => Promise<unknown>;

beforeEach(() => {
  get.mockReset();
  resumo = async () => ({ data: RESUMO_VAZIO });
  get.mockImplementation(async (url?: string) => {
    const u = url ?? "";
    if (u.includes("/crm-summary")) return resumo();
    if (u.startsWith("/api/v1/tags/para-escolher")) return { data: [] };
    return { data: [] };
  });
});

function montar() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CRMSidePanel conversation={conversation} />
    </QueryClientProvider>,
  );
}

const chamadasDoResumo = () => get.mock.calls.filter(([u]) => String(u).includes("/crm-summary")).length;

describe("lateral do chat — bloco 'Sobre a empresa'", () => {
  it("não aparece enquanto carrega; sem dado, aparece com o botão de buscar", async () => {
    let soltar!: (v: unknown) => void;
    resumo = () => new Promise((r) => (soltar = r));
    montar();

    await waitFor(() => expect(chamadasDoResumo()).toBe(1));
    // Carregando: nada do bloco, nem esqueleto.
    expect(screen.queryByTestId("inbox-enrichment")).toBeNull();

    await act(async () =>
      soltar({
        data: {
          ...RESUMO_VAZIO,
          enrichment: null,
          enriquecimento_status: {
            pode_buscar: true,
            motivo_sem_busca: null,
            tem_chave_provedor: true,
            parcial: false,
            proxima_busca_em: null,
            limite_org_atingido: false,
            pode_atualizar: true,
          },
        },
      }),
    );
    const bloco = await screen.findByTestId("inbox-enrichment");
    expect(within(bloco).getByTestId("btn-buscar-dados-da-empresa")).toBeInTheDocument();
  });

  it("contato anonimizado: o bloco não aparece, nem com o botão", async () => {
    const anonimizada = {
      ...conversation,
      contacts: { ...(conversation as { contacts: object }).contacts, is_anonymized: true },
    } as typeof conversation;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CRMSidePanel conversation={anonimizada} />
      </QueryClientProvider>,
    );
    // Com ou sem leitura do resumo, o bloco não pode surgir.
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByTestId("inbox-enrichment")).toBeNull();
    expect(screen.queryByTestId("btn-buscar-dados-da-empresa")).toBeNull();
  });

  it("aparece quando chega o dado da empresa", async () => {
    resumo = async () => ({ data: { ...RESUMO_VAZIO, enrichment: EMPRESA } });
    montar();

    const bloco = await screen.findByTestId("inbox-enrichment");
    expect(within(bloco).getByText("Sobre a empresa")).toBeTruthy();
    expect(within(bloco).getByText("Padaria Pão Quente")).toBeTruthy();
  });

  it("aparece com erro do enriquecimento, e 'Tentar novamente' lê de novo", async () => {
    const user = userEvent.setup();
    resumo = async () => ({ data: { ...RESUMO_VAZIO, enrichment: null, enrichment_error: true } });
    montar();

    const bloco = await screen.findByTestId("inbox-enrichment");
    expect(within(bloco).getByText("Não foi possível carregar o enriquecimento.")).toBeTruthy();
    expect(chamadasDoResumo()).toBe(1);

    resumo = async () => ({ data: { ...RESUMO_VAZIO, enrichment: EMPRESA } });
    await user.click(within(bloco).getByRole("button", { name: "Tentar novamente" }));

    await waitFor(() => expect(chamadasDoResumo()).toBe(2));
    expect(await screen.findByText("Padaria Pão Quente")).toBeTruthy();
  });

  it("aparece quando a leitura do resumo falha", async () => {
    resumo = async () => {
      throw new Error("rede");
    };
    montar();

    const bloco = await screen.findByTestId("inbox-enrichment");
    expect(within(bloco).getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
  });
});
