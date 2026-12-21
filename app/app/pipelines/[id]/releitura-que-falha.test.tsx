/**
 * Releitura que falha não tira da tela um quadro já aberto: ele fica, com um aviso
 * discreto. A caixa de erro é só para quem não tem quadro nenhum.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Pipeline, Stage } from "@/lib/kanban/types";
import { PipelinePageClient } from "./_client";

const { refetch, estado } = vi.hoisted(() => ({
  refetch: vi.fn(),
  estado: { data: undefined as unknown, error: null as Error | null },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/pipelines/p-1",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/kanban/useBoard", () => ({
  useBoard: () => ({
    ...estado,
    refetch,
    isLoading: false,
    pulses: new Map(),
    realtimeStatus: "SUBSCRIBED",
    seguranca: { divergencias: 0, ultimaVerificacao: null },
  }),
}));
vi.mock("@/hooks/kanban/useBulkAction", () => ({ useBulkAction: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock("@/hooks/kanban/useEventosManuais", () => ({ useEventosManuais: () => undefined }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useUser: () => ({ id: "u-1" }),
  useActiveOrg: () => ({ orgId: "org-1", role: "agent" }),
  usePermission: () => false,
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));
vi.mock("@/hooks/kanban/useAssignableAgents", () => ({ useAssignableAgents: () => ({ data: [] }) }));
vi.mock("@/components/kanban/FilterBar", () => ({ FilterBar: () => null }));
vi.mock("@/components/kanban/NewLeadDialog", () => ({ NewLeadDialog: () => null }));
vi.mock("@/components/kanban/KanbanBoard", () => ({ KanbanBoard: () => <div data-testid="quadro" /> }));
vi.mock("@/components/kanban/LeadDossier", () => ({ LeadDossier: () => null }));
vi.mock("@/components/kanban/BulkActionBar", () => ({ BulkActionBar: () => null }));

const FUNIL = { id: "p-1", name: "Vendas", vocabulary: null, settings: {} } as unknown as Pipeline;
const QUADRO = { pipeline: FUNIL, stages: [], leads: [] };

const montar = () =>
  render(
    <PipelinePageClient
      pipelineId="p-1"
      initialName="Vendas"
      role="admin"
      funis={[{ id: "p-1", name: "Vendas" }]}
      funilInicial={FUNIL}
      etapasIniciais={[] as Stage[]}
    />,
  );

beforeEach(() => {
  refetch.mockReset();
  estado.data = QUADRO;
  estado.error = null;
});

describe("releitura do quadro que falha", () => {
  it("⭐ com o quadro aberto: ele continua, com o aviso e o botão de tentar de novo", async () => {
    estado.error = new Error("fora do ar");
    montar();
    expect(screen.getByTestId("quadro")).toBeTruthy();
    expect(screen.queryByText(/Não consegui carregar este funil/)).toBeNull();
    expect(screen.getByTestId("quadro-desatualizado").getAttribute("role")).toBe("status");
    await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("sem quadro nenhum: a caixa de erro", () => {
    estado.data = undefined;
    estado.error = new Error("fora do ar");
    montar();
    expect(screen.getByText(/Não consegui carregar este funil/)).toBeTruthy();
    expect(screen.queryByTestId("quadro")).toBeNull();
    expect(screen.queryByTestId("quadro-desatualizado")).toBeNull();
  });

  it("sem erro: nenhum aviso", () => {
    montar();
    expect(screen.queryByTestId("quadro-desatualizado")).toBeNull();
  });
});
