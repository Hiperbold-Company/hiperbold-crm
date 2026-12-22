/**
 * Ligação arrastada no canvas (porte do oficial #6633), nas duas superfícies do
 * editor: follow-up e automação. O XYFlow não renderiza em jsdom, então o
 * dublê entrega o `onConnect` que o canvas passou a ele.
 */
import { act, render } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import type { FollowupFlowDetailRow } from "@/hooks/followup/useFollowupFlow";
import { fromReactFlow, toReactFlow, type RFEdge, type RFNode } from "@/lib/followup/graph-mappers";
import {
  branchIdForCondition,
  nodeBranches,
  type FlowGraph,
  type FlowNode,
} from "@/lib/followup/graph-schema";
import { FlowCanvas } from "./FlowCanvas";

type Conexao = { source: string; target: string; sourceHandle: string | null; targetHandle: string | null };
type Props = { nodes: RFNode[]; edges: RFEdge[]; onConnect: (c: Conexao) => void };

const captura = vi.hoisted(() => ({ props: null as unknown }));
const atual = () => captura.props as Props;

vi.mock("@xyflow/react", () => ({
  Background: () => null,
  Controls: () => null,
  ConnectionLineType: { SmoothStep: "smoothstep" },
  Handle: () => null,
  Position: { Top: "top", Right: "right", Bottom: "bottom", Left: "left" },
  ReactFlowProvider: ({ children }: { children: ReactNode }) => children,
  ReactFlow: (props: unknown) => {
    captura.props = props;
    return null;
  },
  addEdge: (aresta: RFEdge, arestas: RFEdge[]) => [...arestas, aresta],
  useNodesState: (inicial: RFNode[]) => {
    const [nodes, setNodes] = useState(inicial);
    return [nodes, setNodes, () => {}];
  },
  useEdgesState: (inicial: RFEdge[]) => {
    const [edges, setEdges] = useState(inicial);
    return [edges, setEdges, () => {}];
  },
  useReactFlow: () => ({ screenToFlowPosition: (p: unknown) => p, fitView: async () => {} }),
}));
vi.mock("@/hooks/followup/useFollowupFlow", () => ({ useFollowupFlow: () => ({ data: undefined }) }));
vi.mock("./PublishBar", () => ({ PublishBar: () => null }));
vi.mock("./NodePalette", () => ({ NodePalette: () => null }));
vi.mock("./EtapasDoFluxo", () => ({
  EtapasDoFluxoProvider: ({ children }: { children: ReactNode }) => children,
  useEtapasDoFluxo: () => ({ nomes: {} }),
}));

const posicao = { x: 0, y: 0 };
const fim: FlowNode = { id: "fim", type: "end", label: "Fim", position: posicao, config: { outcome: "converted" } };

const condicao: FlowNode = {
  id: "condicao",
  type: "condition",
  label: "Triagem",
  position: posicao,
  config: {
    combinator: "and",
    branching: "per_check",
    checks: [{ id: "chk_vip", label: "VIP", field: "tag", op: "contains", value: "vip" }],
  },
};
const espera: FlowNode = {
  id: "espera",
  type: "wait",
  label: "Espera",
  position: posicao,
  config: { mode: "until_reply", timeout_ms: 300_000 },
} as FlowNode;

// Os blocos que só as automações têm e que ramificam.
const DAS_AUTOMACOES = [
  { type: "message", config: { options: { items: [{ id: "op_sim", label: "Sim" }] } } },
  { type: "question", config: {} },
  { type: "crm_action", config: {} },
  { type: "field_op", config: {} },
  { type: "http_request", config: {} },
  { type: "random_split", config: { percent_a: 50 } },
  { type: "instagram_private_reply", config: {} },
  { type: "instagram_public_reply", config: {} },
  { type: "instagram_check_follow", config: {} },
].map((n) => ({ ...n, id: n.type, label: n.type, position: posicao }) as unknown as FlowNode);

function montar(surface: "followup" | "automacao", nodes: FlowNode[]) {
  const detalhe = {
    id: "flow-1",
    name: "Fluxo",
    status: "draft",
    surface,
    draft_graph: { nodes, edges: [] } satisfies FlowGraph,
    handoff_policy: "pause",
    trigger_config: {},
    versions_count: 1,
    previous_version_id: null,
  } as unknown as FollowupFlowDetailRow;
  render(<FlowCanvas flowId="flow-1" initialData={detalhe} />);
}

/** Puxa uma ligação de cada saída do nó e confere o ramo, inclusive ao reabrir. */
function puxarCadaSaida(origem: FlowNode) {
  for (const ramo of nodeBranches(origem)) {
    act(() => atual().onConnect({ source: origem.id, target: "fim", sourceHandle: ramo.id, targetHandle: null }));
    const nascida = atual().edges.at(-1)!;
    expect(branchIdForCondition(origem, nascida.data!.condition), `${origem.type}/${ramo.id}`).toBe(ramo.id);
    const reaberta = toReactFlow(fromReactFlow(atual().nodes, atual().edges)).edges.at(-1)!;
    expect(reaberta.sourceHandle, `${origem.type}/${ramo.id}`).toBe(ramo.id);
  }
}

describe.each([
  ["followup", [condicao, espera]],
  ["automacao", [condicao, espera, ...DAS_AUTOMACOES]],
] as const)("FlowCanvas, ligação arrastada em %s", (surface, origens) => {
  it("nasce no ramo da saída de onde o arrasto saiu", () => {
    montar(surface, [...origens, fim]);
    for (const origem of origens) puxarCadaSaida(origem);
  });

  it("saída que o passo não tem não cria ligação nenhuma", () => {
    montar(surface, [condicao, fim]);
    act(() => atual().onConnect({ source: "condicao", target: "fim", sourceHandle: "chk_apagada", targetHandle: null }));
    expect(atual().edges).toHaveLength(0);
  });
});
