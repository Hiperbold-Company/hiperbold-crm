/**
 * No celular o painel cobre a barra do editor: excluir a caixa precisa estar no
 * próprio painel. O React Flow não renderiza em jsdom; o dublê entrega o clique.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import type { AutomationRuleRow } from "@/hooks/webhooks/useAutomationRules";
import { caixaPodeSairDoDesenho } from "@/lib/automation/desenho-da-regra";

import { CanvasDaAutomacao } from "./CanvasDaAutomacao";

type No = { id: string; data: { kind: string } };
type Props = { nodes: No[]; onNodeClick: (e: unknown, no: No) => void };
const captura = vi.hoisted(() => ({ props: null as unknown }));
const atual = () => captura.props as Props;

vi.mock("@xyflow/react", () => ({
  Background: () => null,
  Controls: () => null,
  ConnectionLineType: { SmoothStep: "smoothstep" },
  ReactFlowProvider: ({ children }: { children: ReactNode }) => children,
  ReactFlow: (props: unknown) => {
    captura.props = props;
    return null;
  },
  useNodesState: (inicial: unknown[]) => {
    const [nodes, setNodes] = useState(inicial);
    return [nodes, setNodes, () => {}];
  },
  useEdgesState: (inicial: unknown[]) => {
    const [edges, setEdges] = useState(inicial);
    return [edges, setEdges, () => {}];
  },
  useReactFlow: () => ({ screenToFlowPosition: (p: unknown) => p, fitView: async () => {} }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ setQueryData: vi.fn() }) }));
vi.mock("@/hooks/webhooks/useAutomationRules", () => ({
  useCreateAutomationRule: () => ({ isPending: false }),
  useUpdateAutomationRule: () => ({ isPending: false }),
}));
vi.mock("./PaletaDaAutomacao", () => ({ PaletaDaAutomacao: () => null, DND_DA_AUTOMACAO: "x" }));
vi.mock("./PainelDaCaixa", () => ({
  PainelDaAcao: () => null,
  PainelDaLigacao: () => null,
  PainelDasCondicoes: () => null,
  PainelDoGatilho: () => null,
  ResumoDaAutomacao: () => null,
}));

const REGRA = {
  id: "r1",
  name: "Regra",
  is_active: false,
  trigger_event: "lead.created",
  trigger_config: {},
  conditions: [{ field: "lead.title", op: "eq", value: "x" }],
  actions: [{ type: "add_tag", config: { tags: ["vip"] } }],
} as unknown as AutomationRuleRow;

function selecionar(kind: string) {
  const no = atual().nodes.find((n) => n.data.kind === kind)!;
  act(() => atual().onNodeClick({}, no));
}

describe("excluir a caixa pelo painel", () => {
  it("o botão fica no painel, fora da área que rola, e exclui depois de confirmar", () => {
    render(<CanvasDaAutomacao regra={REGRA} />);
    selecionar("acao");

    const botao = within(screen.getByTestId("designer-painel")).getByTestId("designer-painel-excluir");
    expect(botao.closest(".overflow-y-auto")).toBeNull();
    const antes = atual().nodes.length;
    fireEvent.click(botao);
    expect(atual().nodes).toHaveLength(antes);
    fireEvent.click(screen.getByRole("button", { name: "Excluir" }));
    expect(atual().nodes).toHaveLength(antes - 1);
  });

  it("o gatilho não oferece excluir", () => {
    render(<CanvasDaAutomacao regra={REGRA} />);
    selecionar("gatilho");
    expect(screen.queryByTestId("designer-painel-excluir")).toBeNull();
  });

  it("a caixa de condições com grupo preservado não pode sair", () => {
    expect(caixaPodeSairDoDesenho({ kind: "condicoes", linhas: [], grupoPreservado: { any: [] } as never })).toBe(false);
    expect(caixaPodeSairDoDesenho({ kind: "condicoes", linhas: [] })).toBe(true);
  });
});
