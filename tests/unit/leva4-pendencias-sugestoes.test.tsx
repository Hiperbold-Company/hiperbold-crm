/**
 * Pendências da Leva 4 em IA › Sugestões (conferência com o v49):
 * - as pílulas Vencida e Não executada existem e filtram pelo MESMO estado do selo;
 * - "Aceitas no mês" soma as confirmações aprovadas às das próximas ações.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get: apiGet, patch: vi.fn(), post: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/app/ai/proposals",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermission: () => true }));

import { ProposalsList } from "@/app/app/ai/proposals/_components/ProposalsList";

const conf = (id: string, rotulo: string, extra: Record<string, unknown>) => ({
  id,
  tool_name: "crm_close_demand",
  rotulo,
  args: {},
  rotulos: {},
  revisao: "a".repeat(64),
  contato: null,
  status: "pending",
  resultado_codigo: null,
  proposed_at: "2026-12-01T10:00:00Z",
  decided_at: null,
  decided_by: null,
  agent_name: "Pós-venda",
  ...extra,
});

function abrir(confirmacoes: Record<string, unknown>, proposals: Record<string, unknown> = {}) {
  apiGet.mockImplementation(async (caminho: string) =>
    caminho === "/api/v1/ai/tool-confirmations"
      ? { data: { pode_decidir: true, pending: [], history: [], ...confirmacoes } }
      : { data: { pending: [], history: [], ...proposals } },
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  return render(
    <ProvedorDoRedesign ligado>
      <QueryClientProvider client={qc}>
        <ProposalsList canDecide />
      </QueryClientProvider>
    </ProvedorDoRedesign>,
  );
}

afterEach(cleanup);
beforeEach(() => apiGet.mockReset());

describe("Sugestões — pílulas Vencida e Não executada", () => {
  const dados = {
    pending: [
      conf("p1", "Pendente nova", {}),
      conf("p2", "Pendente velha", { vencida: true }),
    ],
    history: [
      conf("h1", "Falhou na execução", { status: "failed", resultado_codigo: "argumentos_mudaram", decided_at: "2026-12-01T11:00:00Z" }),
      conf("h2", "Venceu e foi marcada", { status: "failed", resultado_codigo: "vencida", decided_at: "2026-12-01T11:00:00Z" }),
      conf("h3", "Ação já aprovada", { status: "approved", decided_at: "2026-12-01T11:00:00Z" }),
    ],
  };
  const pilula = (nome: RegExp) => screen.getByRole("button", { name: nome });

  it("cada pílula conta e filtra pelo estado do selo", async () => {
    abrir(dados);
    await screen.findByText("Pendente nova");
    expect(pilula(/^Vencida\s*2$/)).toBeTruthy(); // a pendente velha + a que virou failed/vencida
    expect(pilula(/^Não executada\s*1$/)).toBeTruthy();
    expect(pilula(/^Nova\s*1$/)).toBeTruthy();

    fireEvent.click(pilula(/^Vencida/));
    expect(screen.getByText("Pendente velha")).toBeTruthy();
    expect(screen.getByText("Venceu e foi marcada")).toBeTruthy();
    expect(screen.queryByText("Pendente nova")).toBeNull();
    expect(screen.queryByText("Falhou na execução")).toBeNull();

    fireEvent.click(pilula(/^Não executada/));
    expect(screen.getByText("Falhou na execução")).toBeTruthy();
    expect(screen.queryByText("Venceu e foi marcada")).toBeNull();
    expect(screen.queryByText("Ação já aprovada")).toBeNull();
  });
});

describe("Sugestões — Aceitas no mês soma as confirmações", () => {
  const kpi = () => {
    const rotulo = screen.queryByText("Aceitas no mês");
    return rotulo ? within(rotulo.parentElement as HTMLElement).queryByText(/^\d+$/)?.textContent : undefined;
  };

  it("próximas ações + ações de ferramenta aprovadas", async () => {
    abrir({ aprovadas_no_mes: 5 }, { approved_this_month: 73 });
    await screen.findByText("Aceitas no mês");
    expect(kpi()).toBe("78");
  });

  it("contagem das confirmações que falhou: sem o KPI, em vez de um total menor", async () => {
    abrir({ aprovadas_no_mes: null }, { approved_this_month: 73 });
    await screen.findByText("Esperando decisão");
    expect(screen.queryByText("Aceitas no mês")).toBeNull();
  });

  it("servidor sem o campo (clone antigo): fica o número das próximas ações", async () => {
    abrir({}, { approved_this_month: 73 });
    await screen.findByText("Aceitas no mês");
    expect(kpi()).toBe("73");
  });
});
