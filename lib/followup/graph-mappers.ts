import type { Node, Edge } from "@xyflow/react";

import { branchIdForCondition, conditionForBranch, nodeBranches } from "./graph-schema";
import type { FlowGraph, FlowNode, FlowEdge, NodeType } from "./graph-schema";

/**
 * FlowGraph (Task 2.1) ⇄ React Flow node/edge arrays for the visual builder
 * (Task 6.2). Pure, no DB. React Flow's own `Node`/`Edge` shapes carry
 * id/type/position/data — `label` and `config` live under `data` because RF
 * has no first-class slot for them, everything else maps 1:1.
 */

// `errors` is UI-only (Task 6.2 — publish 422 anchored to the offending node),
// never read/written by the mappers below; `data` is `Record<string, unknown>`
// per @xyflow/react's Node<NodeData> constraint, so it can't be dropped here.
export type RFNodeData = { label: string; config: FlowNode["config"]; errors?: string[] };
export type RFNode = Node<RFNodeData, NodeType>;

export type RFEdgeData = { priority: number; condition: FlowEdge["condition"] };
export type RFEdge = Edge<RFEdgeData>;

export function toReactFlow(graph: FlowGraph): { nodes: RFNode[]; edges: RFEdge[] } {
  const nodes: RFNode[] = graph.nodes.map((n) => ({
    id: n.id,
    type: n.type,
    position: { x: n.position.x, y: n.position.y },
    data: { label: n.label, config: n.config },
  }));
  const nodesById = new Map(graph.nodes.map((n) => [n.id, n]));
  const edges: RFEdge[] = graph.edges.map((e) => {
    const source = nodesById.get(e.source);
    // `sourceHandle` é DERIVADO, nunca guardado: a verdade da aresta é a
    // `condition`. Sem recalcular aqui, reabrir um fluxo salvo desenharia toda
    // aresta saindo da primeira bolinha — o roteamento continuaria certo e só o
    // desenho mentiria, que é o tipo de defeito que ninguém percebe a tempo.
    const branches = source ? nodeBranches(source) : [];
    const branchId = source ? branchIdForCondition(source, e.condition) : null;
    const sourceHandle = branches.length > 1 && branchId !== null ? branchId : undefined;
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      ...(sourceHandle !== undefined ? { sourceHandle } : {}),
      data: { priority: e.priority, condition: e.condition },
    };
  });
  return { nodes, edges };
}

/**
 * A aresta de uma ligação arrastada no canvas, no ramo da bolinha de onde o
 * arrasto saiu. `null` quando falta a origem ou o destino, ou quando a saída não
 * é ramo do nó: virar `always` em silêncio penduraria a ligação no ramo errado.
 * Sem `sourceHandle` é o nó de saída única, cuja condição é `always`.
 */
export function arestaDaConexao(
  nodes: RFNode[],
  conexao: {
    source: string;
    target: string;
    sourceHandle?: string | null;
    targetHandle?: string | null;
  },
): Omit<RFEdge, "id"> | null {
  const origem = nodes.find((n) => n.id === conexao.source);
  if (!origem || !nodes.some((n) => n.id === conexao.target)) return null;
  const condition: FlowEdge["condition"] | null = conexao.sourceHandle
    ? conditionForBranch(toFlowNode(origem), conexao.sourceHandle)
    : { type: "always" };
  if (!condition) return null;
  return {
    source: conexao.source,
    target: conexao.target,
    sourceHandle: conexao.sourceHandle,
    targetHandle: conexao.targetHandle,
    data: { priority: 0, condition },
  };
}

/**
 * O que sobrou sem ligação no rascunho: os passos sem nenhuma ligação (nem
 * chegando nem saindo) e quantas ligações não pousam em saída nenhuma do passo
 * de origem (regra apagada com a ligação ainda lá). O fim do fluxo e a saída que
 * ainda não foi puxada não entram: quem os cobra é o publicar.
 */
export function avisosDeConexao(graph: FlowGraph): { soltos: FlowNode[]; invalidas: number } {
  const porId = new Map(graph.nodes.map((n) => [n.id, n]));
  const ligados = new Set<string>();
  let invalidas = 0;
  for (const aresta of graph.edges) {
    const origem = porId.get(aresta.source);
    const ramo = origem ? branchIdForCondition(origem, aresta.condition) : null;
    // `always` devolve o id do escape mesmo no nó que não tem escape (sorteio).
    if (!origem || !porId.has(aresta.target) || !nodeBranches(origem).some((b) => b.id === ramo)) {
      invalidas += 1;
      continue;
    }
    ligados.add(aresta.source);
    ligados.add(aresta.target);
  }
  // Com um passo só não há com o que ligar.
  const soltos = graph.nodes.length > 1 ? graph.nodes.filter((n) => !ligados.has(n.id)) : [];
  return { soltos, invalidas };
}

/** Extracts the config type belonging to a single arm of the FlowNode union. */
type ConfigOf<T extends NodeType> = Extract<FlowNode, { type: T }>["config"];

/** Exported for the edge condition panel (Task 6.3) — reads a live RFNode's classes/config as a FlowNode. */
export function toFlowNode(n: RFNode): FlowNode {
  const shared = {
    id: n.id,
    label: n.data.label,
    position: { x: n.position.x, y: n.position.y },
  };
  const type = n.type as NodeType;
  switch (type) {
    case "trigger":
      return { ...shared, type, config: n.data.config as ConfigOf<"trigger"> };
    case "wait":
      return { ...shared, type, config: n.data.config as ConfigOf<"wait"> };
    case "condition":
      return { ...shared, type, config: n.data.config as ConfigOf<"condition"> };
    case "ai_classify":
      return { ...shared, type, config: n.data.config as ConfigOf<"ai_classify"> };
    case "match_reply":
      return { ...shared, type, config: n.data.config as ConfigOf<"match_reply"> };
    case "repeat":
      return { ...shared, type, config: n.data.config as ConfigOf<"repeat"> };
    case "action":
      return { ...shared, type, config: n.data.config as ConfigOf<"action"> };
    case "internal_task":
      return { ...shared, type, config: n.data.config as ConfigOf<"internal_task"> };
    case "move_lead":
      return { ...shared, type, config: n.data.config as ConfigOf<"move_lead"> };
    case "edit_lead_tag":
      return { ...shared, type, config: n.data.config as ConfigOf<"edit_lead_tag"> };
    case "end":
      return { ...shared, type, config: n.data.config as ConfigOf<"end"> };
    case "collect":
      return { ...shared, type, config: n.data.config as ConfigOf<"collect"> };
    case "skill":
      return { ...shared, type, config: n.data.config as ConfigOf<"skill"> };
    case "crm_action":
      return { ...shared, type, config: n.data.config as ConfigOf<"crm_action"> };
    case "field_op":
      return { ...shared, type, config: n.data.config as ConfigOf<"field_op"> };
    case "message":
      return { ...shared, type, config: n.data.config as ConfigOf<"message"> };
    case "question":
      return { ...shared, type, config: n.data.config as ConfigOf<"question"> };
    case "instagram_private_reply":
      return { ...shared, type, config: n.data.config as ConfigOf<"instagram_private_reply"> };
    case "instagram_public_reply":
      return { ...shared, type, config: n.data.config as ConfigOf<"instagram_public_reply"> };
    case "instagram_check_follow":
      return { ...shared, type, config: n.data.config as ConfigOf<"instagram_check_follow"> };
    case "http_request":
      return { ...shared, type, config: n.data.config as ConfigOf<"http_request"> };
    case "random_split":
      return { ...shared, type, config: n.data.config as ConfigOf<"random_split"> };
    default: {
      const exhaustive: never = type;
      throw new Error(`unknown node type: ${String(exhaustive)}`);
    }
  }
}

/** Deep-equal with sorted object keys — safe against key-order drift across a jsonb round trip. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Used by the builder's dirty-state indicator (PublishBar, Task 6.2) — not order-sensitive. */
export function graphsEqual(a: FlowGraph, b: FlowGraph): boolean {
  return stableStringify(a) === stableStringify(b);
}

export function fromReactFlow(nodes: RFNode[], edges: RFEdge[]): FlowGraph {
  return {
    nodes: nodes.map(toFlowNode),
    edges: edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      priority: e.data?.priority ?? 0,
      condition: e.data?.condition ?? { type: "always" },
    })),
  };
}
