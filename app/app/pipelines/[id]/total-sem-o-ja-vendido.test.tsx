import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import type { Pipeline, Stage } from "@/lib/kanban/types";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

import { PipelinePageClient } from "./_client";

/** "N em aberto · R$" do cabeçalho: o negócio aberto com venda registrada conta, o já vendido não soma. */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/pipelines/p-1",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/kanban/useBoard", () => {
  const negocio = (id: string, valor: number, vendas: boolean) => ({
    id, title: id, status: "open", stage_id: "e-1", tags: [], value_cents: valor, currency: "BRL", valor_pelas_vendas: vendas,
  });
  const data = {
    pipeline: { id: "p-1", name: "Vendas", vocabulary: null, settings: null },
    stages: [],
    leads: [negocio("a", 100_000, false), negocio("b", 70_000, true)],
  };
  return {
    useBoard: () => ({
      data, isLoading: false, error: null, pulses: new Map(), realtimeStatus: "SUBSCRIBED",
      seguranca: { divergencias: 0, ultimaVerificacao: null },
    }),
  };
});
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
vi.mock("@/components/kanban/KanbanBoard", () => ({ KanbanBoard: () => null }));
vi.mock("@/components/kanban/LeadDossier", () => ({ LeadDossier: () => null }));
vi.mock("@/components/kanban/BulkActionBar", () => ({ BulkActionBar: () => null }));
vi.mock("@/hooks/kanban/useLeadsPaginados", () => ({
  LEADS_POR_PAGINA: 50,
  useLeadsPaginados: () => ({ data: undefined, isLoading: false, error: null }),
}));

it("conta os dois negócios e soma só o que ainda não foi vendido", () => {
  const { container } = render(
    <ProvedorDoRedesign ligado>
      <PipelinePageClient
        pipelineId="p-1"
        initialName="Vendas"
        role="agent"
        funis={[{ id: "p-1", name: "Vendas" }]}
        funilInicial={{ id: "p-1", name: "Vendas", vocabulary: null, settings: {} } as unknown as Pipeline}
        etapasIniciais={[{ id: "e-1", name: "Entrada", position: 0 }] as unknown as Stage[]}
      />
    </ProvedorDoRedesign>,
  );
  expect(container.textContent!.replace(/\s/g, " ")).toContain("2 em aberto · R$ 1.000");
});
