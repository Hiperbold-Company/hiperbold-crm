/** O aviso do rascunho na barra do editor (porte do oficial #6633). */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { FollowupFlowDetailRow } from "@/hooks/followup/useFollowupFlow";
import type { FlowEdge, FlowGraph, FlowNode } from "@/lib/followup/graph-schema";
import { PublishBar } from "./PublishBar";

vi.mock("@/hooks/followup/useFollowupFlow", () => {
  const mutacao = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false });
  return {
    useDeleteFollowupFlow: mutacao,
    useDisableFollowupFlow: mutacao,
    usePublishFollowupFlow: mutacao,
    useRenameFollowupFlow: mutacao,
    useRollbackFollowupFlow: mutacao,
    useSaveFollowupFlowDraft: mutacao,
    useUpdateHandoffPolicy: mutacao,
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("./TriggerConfigControl", () => ({ TriggerConfigControl: () => null }));
vi.mock("./TestarAutomacao", () => ({ TestarAutomacao: () => null }));
vi.mock("@/app/app/automacoes/_components/ExportarAutomacaoButton", () => ({
  ExportarAutomacaoButton: () => null,
}));

const no = (id: string, type: FlowNode["type"], label: string, config: unknown = {}) =>
  ({ id, type, label, position: { x: 0, y: 0 }, config }) as unknown as FlowNode;
const liga = (id: string, source: string, target: string, condition: FlowEdge["condition"] = { type: "always" }) => ({
  id,
  source,
  target,
  priority: 0,
  condition,
});

const inicio = no("n1", "trigger", "Início");
const fim = no("n2", "end", "Fim", { outcome: "converted" });

function montar(surface: "followup" | "automacao", graph: FlowGraph) {
  render(
    <PublishBar
      flowId="fluxo-1"
      flow={
        {
          id: "fluxo-1",
          name: "Fluxo",
          status: "draft",
          surface,
          handoff_policy: "pause",
          trigger_config: {},
          versions_count: 1,
          previous_version_id: null,
        } as unknown as FollowupFlowDetailRow
      }
      graph={graph}
      dirty={false}
      selection={null}
      onDeleteSelection={() => {}}
      onSaved={() => {}}
      onPublishErrors={() => {}}
      onPublishSuccess={() => {}}
    />,
  );
  return screen.queryByTestId("avisos-de-conexao");
}

describe.each(["followup", "automacao"] as const)("aviso de ligação em %s", (surface) => {
  it("nomeia o passo que ficou sem ligação", () => {
    const aviso = montar(surface, {
      nodes: [inicio, fim, no("n3", "wait", "Esperar um dia", { mode: "fixed", duration_ms: 300_000 })],
      edges: [liga("e1", "n1", "n2")],
    });
    expect(aviso).toHaveTextContent("Passos sem ligação: Esperar um dia");
    expect(aviso).not.toHaveTextContent("Fim");
  });

  it("não acusa o fim nem o passo com saída ainda não puxada", () => {
    const aviso = montar(surface, {
      nodes: [inicio, no("n3", "crm_action", "Ação"), fim],
      edges: [liga("e1", "n1", "n3"), liga("e2", "n3", "n2")],
    });
    expect(aviso).toBeNull();
  });

  it("não acusa o rascunho de um passo só", () => {
    expect(montar(surface, { nodes: [inicio], edges: [] })).toBeNull();
  });

  it("conta a ligação que ficou sem saída no passo", () => {
    const aviso = montar(surface, {
      nodes: [inicio, no("n3", "random_split", "Sorteio", { percent_a: 50 }), fim],
      // O sorteio não tem saída de escape: `always` não pousa em ramo nenhum.
      edges: [liga("e1", "n1", "n3"), liga("e2", "n3", "n2")],
    });
    expect(aviso).toHaveTextContent("Ligações sem saída: 1");
  });
});
