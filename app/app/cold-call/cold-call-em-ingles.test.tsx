/**
 * Item 293 (fase 6): a sessão de ligação do Cold Call, para quem usa em inglês, não mostra
 * a situação nem a temperatura do lead em português.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api/client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

import { ColdCall } from "./_client";

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ orgId: "org-1", name: "Clinic", role: "admin" }),
  useUser: () => ({ id: "u", email: "u@x.com" }),
}));
vi.mock("@/hooks/team/useTeamMembers", () => ({ useTeamMembers: () => ({ data: { data: [] } }) }));
vi.mock("./_guia", () => ({ GuiaDoColdCall: () => null, guiaJaVisto: () => true }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));
vi.mock("@/hooks/voice/useVoiceSessionStatus", () => ({ useVoiceSessionStatus: () => ({ data: undefined, refetch: vi.fn() }) }));
vi.mock("@/components/voice/VoiceCallContext", () => ({
  useVoiceCall: () => ({ call: null, startCall: vi.fn(), hangUp: vi.fn(), ultimoFim: null }),
}));
vi.mock("@/app/app/kanban/_components/ImportarLeads", () => ({ ImportarLeads: () => null }));

const FUNIL = { id: "funil", name: "Cold Call", slug: "cold-call", description: null, position: 1, is_default: false };
const LEAD = {
  id: "lead-1",
  titulo: "Jane",
  descricao: null,
  tags: [],
  contato_id: "contato-1",
  tem_foto: false,
  nao_ligar: null,
  contato_nome: "Jane Doe",
  telefone: "+15550100000",
  email: null,
  endereco: null,
  conversa_id: null,
  responsavel_id: null,
  etapa: "na-fila",
  etapa_nome: "Queue",
  tentativas: 0,
  ultima_tentativa_em: null,
  ultimo_resultado: null,
  historico: [],
  criado_em: "2026-11-01T00:00:00Z",
};

afterEach(cleanup);

describe("Cold Call em inglês", () => {
  it("a temperatura e a situação da ligação saem em inglês", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { funil: FUNIL, roteiro: "", leads: [LEAD] } });
    const { container } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <IdiomaProvider locale="en">
          <ColdCall />
        </IdiomaProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByTestId("vamos-comecar"));
    expect((await screen.findByTestId("temperatura-do-lead")).textContent).toContain("New lead");
    expect(container.textContent).not.toMatch(/Lead novo|Pronto para ligar/);
  });
});
