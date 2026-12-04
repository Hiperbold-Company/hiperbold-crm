import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { CRMSidePanel } from "@/components/inbox/CRMSidePanel";

/**
 * "REGISTRAR EVENTO" NO CHAT GRAVA NO NEGÓCIO DESTA CONVERSA (patch Histórico, 04/12).
 *
 * A lateral fica montada ao trocar de conversa, e o resumo do contato novo chega
 * depois. Enquanto ele não chega, o negócio da conversa anterior ainda estava no
 * estado — e o botão gravaria o evento de Bruno na ficha de Ana. O dublê do
 * `RegistrarEvento` mostra o negócio para onde o evento iria.
 */

const ORG = "00000000-0000-4000-8000-0000000012ad";
const CONTATO_A = "c0000000-0000-4000-8000-00000000001a";
const CONTATO_B = "c0000000-0000-4000-8000-00000000001b";

function conversaDe(id: string, contato: string, nome: string) {
  return {
    id,
    organization_id: ORG,
    contact_id: contato,
    tags: [],
    contacts: { id: contato, display_name: nome, name: null, phone_number: "5511999", tags: [] },
  } as unknown as React.ComponentProps<typeof CRMSidePanel>["conversation"];
}

const negocio = (id: string, contato: string) => ({
  id,
  organization_id: ORG,
  contact_id: contato,
  title: `Negócio ${id}`,
  status: "open",
  pipeline_id: "p1",
  stage_id: "s1",
  custom_fields: {},
  tags: [],
  value_cents: null,
  currency: "BRL",
});

let liberarB: () => void = () => {};
const resumoB = new Promise<void>((r) => {
  liberarB = r;
});

vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: async (url?: string) => {
      const u = String(url ?? "");
      if (!u.includes("/crm-summary")) return { data: [] };
      const vazio = { orders: [], activities: [], demandas: [], fatos: [], historico: [] };
      if (u.includes(CONTATO_B)) {
        await resumoB;
        return { data: { ...vazio, leads: [negocio("lead-b", CONTATO_B)] } };
      }
      return { data: { ...vazio, leads: [negocio("lead-a", CONTATO_A)] } };
    },
    post: vi.fn(),
    patch: vi.fn(),
  },
}));
vi.mock("@/components/kanban/RegistrarEvento", () => ({
  RegistrarEvento: ({ leadId }: { leadId: string }) => <div data-testid="registrar-dublê">{leadId}</div>,
}));
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({
  useDefaultPipeline: () => ({ data: null, isError: false }),
}));
vi.mock("@/components/contacts/CartaoDaCarteira", () => ({ CartaoDaCarteira: () => null }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  usePermission: () => true,
  useAuth: () => ({ user: { support: null }, activeOrg: { id: ORG, role: "agent" } }),
}));

describe("lateral do chat — Registrar evento e troca de conversa", () => {
  it("A → B: enquanto o resumo de B não chega, não há botão; depois ele aponta para o negócio de B", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const comProvedor = (c: React.ComponentProps<typeof CRMSidePanel>["conversation"]) => (
      <QueryClientProvider client={qc}>
        <CRMSidePanel conversation={c} />
      </QueryClientProvider>
    );
    const { rerender } = render(comProvedor(conversaDe("cv-a", CONTATO_A, "Ana")));
    // Controle positivo: com o resumo de A, o botão existe e aponta para o negócio de A.
    expect((await screen.findByTestId("registrar-dublê")).textContent).toBe("lead-a");

    rerender(comProvedor(conversaDe("cv-b", CONTATO_B, "Bruno")));
    await waitFor(() => expect(screen.queryByTestId("registrar-dublê")).toBeNull());

    liberarB();
    expect((await screen.findByTestId("registrar-dublê")).textContent).toBe("lead-b");
  });
});
