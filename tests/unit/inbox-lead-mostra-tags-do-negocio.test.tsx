import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { CRMSidePanel } from "@/components/inbox/CRMSidePanel";

/**
 * As tags do NEGÓCIO saíram da conversa (parte 2a da unificação das etiquetas
 * no contato). Antes, a linha só-leitura existia porque a condição de etiqueta
 * lia `crm_leads.tags` e quem atendia não via a etiqueta; agora a etiqueta de um
 * negócio com contato mora no CONTATO, a caixa que o painel já mostra e edita.
 */

const CONTACT = "c0000000-0000-4000-8000-000000000001";

const conversation = {
  id: "cv-1",
  organization_id: "org-1",
  contact_id: CONTACT,
  tags: [],
  contacts: { id: CONTACT, display_name: "Fulana", name: null, phone_number: "5511999", tags: [] },
} as unknown as React.ComponentProps<typeof CRMSidePanel>["conversation"];

function leadRow(id: string, tags: string[] | null) {
  return {
    id, title: "Felipe", status: "open", value_cents: null, currency: null,
    updated_at: "2026-09-15T12:00:00Z", pipeline_id: `p-${id}`, custom_fields: {}, field_defs: [],
    funil_nome: "Vendas", etapa_nome: "Proposta enviada", tags,
  };
}

const get = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: (...args: unknown[]) => get(...args), post: vi.fn(), patch: vi.fn() },
}));
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({
  useDefaultPipeline: () => ({ data: null, isError: false }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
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
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { support: null } }),
  usePermission: () => true,
  useFusoDaOrganizacao: () => null,
}));

function renderPainel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CRMSidePanel conversation={conversation} />
    </QueryClientProvider>,
  );
}

function resposta(leads: unknown[]) {
  return { data: { leads, orders: [], activities: [], demandas: [], fatos: [], historico: [] } };
}

beforeEach(() => get.mockReset());

describe("painel do inbox — tags do negócio (parte 2a: a etiqueta mora no contato)", () => {
  // Todo negócio do painel é do contato da conversa, e a etiqueta dele mora no
  // CONTATO — que o editor do painel já mostra. A linha só-leitura com a coluna
  // crua do negócio saiu: repetiria a etiqueta ou mostraria a velha.
  it("com um negócio só, a linha só-leitura das tags do negócio não aparece", async () => {
    get.mockResolvedValue(resposta([leadRow("l-1", ["cliente-vip", "tenis-corrida-01"])]));
    renderPainel();

    const linha = await screen.findByTestId("inbox-lead-unico");
    expect(within(linha).queryByTestId("inbox-lead-tags")).toBeNull();
    expect(linha.textContent).not.toContain("tenis-corrida-01");
  });

  it("com vários negócios, nenhum mostra a coluna crua", async () => {
    get.mockResolvedValue(resposta([leadRow("l-1", ["tenis-corrida-01"]), leadRow("l-2", ["ventilador-mesa-02"])]));
    renderPainel();

    await screen.findByTestId("inbox-lead-l-1");
    expect(screen.queryByTestId("inbox-lead-tags")).toBeNull();
  });
});
