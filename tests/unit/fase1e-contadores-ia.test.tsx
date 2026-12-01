/**
 * FASE 1e — contadores das telas de IA (só com o redesign ligado).
 *
 * Ligada: o número que o servidor mandou aparece (Execuções no mês/hoje e coluna Agente,
 * Alertas mais antigo sem decisão, Sugestões aceitas no mês). Desligada: nada disso muda.
 * Dado ausente (`null`/`undefined`) omite o KPI em vez de inventar zero.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: apiGet, patch: vi.fn(), post: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/app/ai/runs",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermission: () => true }));

import { AgentInboxList } from "@/app/app/ai/inbox/_components/AgentInboxList";
import { ProposalsList } from "@/app/app/ai/proposals/_components/ProposalsList";
import { ExecucoesDeIa } from "@/app/app/ai/runs/_components/ExecucoesDeIa";

function envolver(ligado: boolean, filho: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const miolo = <QueryClientProvider client={qc}>{filho}</QueryClientProvider>;
  return render(ligado ? <ProvedorDoRedesign ligado>{miolo}</ProvedorDoRedesign> : miolo);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Execuções — no mês, hoje e agente", () => {
  const base = {
    purpose: "x",
    provider: "openrouter",
    provedorRotulo: "OpenRouter",
    model: "openai/gpt-6",
    status: "ok",
    error_code: null,
    error_message: null,
    http_status: null,
    consequencia: null,
    oQueFazer: null,
    porQueEsteModelo: null,
    input_tokens: 1,
    output_tokens: 1,
    cost_cents: null,
    latency_ms: 100,
    created_at: "2026-11-20T15:00:00Z",
  };
  function resposta(resumoExtra: Record<string, unknown>) {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: {
                execucoes: [
                  { ...base, id: "r1", pontoRotulo: "Responder o cliente", agente_nome: "Luna" },
                  { ...base, id: "r2", pontoRotulo: "Classificar", agente_nome: null },
                ],
                resumo: { total: 2, erros: 0, porCodigo: [], ...resumoExtra },
              },
            }),
            { status: 200 },
          ),
      ),
    );
  }

  it("ligada: mostra no mês, hoje e o nome do agente (— quando não há)", async () => {
    resposta({ no_mes: 137, hoje: 9 });
    envolver(true, <ExecucoesDeIa />);
    await screen.findByText("Responder o cliente");
    expect(screen.getByText("No mês")).toBeTruthy();
    expect(screen.getByText("137")).toBeTruthy();
    expect(screen.getByText("Hoje")).toBeTruthy();
    expect(screen.getByText("9")).toBeTruthy();
    expect(screen.getByText("Luna")).toBeTruthy();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  it("ligada com contagem indisponível: os KPIs somem, não viram zero", async () => {
    resposta({ no_mes: null, hoje: null });
    envolver(true, <ExecucoesDeIa />);
    await screen.findByText("Responder o cliente");
    expect(screen.queryByText("No mês")).toBeNull();
    expect(screen.queryByText("Hoje")).toBeNull();
  });

  it("desligada: nada de KPI nem de nome de agente", async () => {
    resposta({ no_mes: 137, hoje: 9 });
    envolver(false, <ExecucoesDeIa />);
    await screen.findByTestId("execucao-r1");
    expect(screen.queryByText("No mês")).toBeNull();
    expect(screen.queryByText("Luna")).toBeNull();
  });
});

describe("Sugestões — aceitas no mês", () => {
  const dados = (extra: Record<string, unknown>) => ({
    data: {
      pending: [
        { lead_id: "l1", lead_title: "Maria", stage_name: null, contact_name: null, next_action: "Ligar amanhã", seq: 1, proposed_at: "2026-11-20T10:00:00Z" },
      ],
      history: [],
      ...extra,
    },
  });
  beforeEach(() => apiGet.mockReset());
  // As ações de ferramenta que pedem confirmação (1049) têm rota própria e outro formato.
  const responder = (extra: Record<string, unknown>) =>
    apiGet.mockImplementation(async (caminho: string) =>
      caminho === "/api/v1/ai/tool-confirmations" ? { data: { pending: [], history: [] } } : dados(extra),
    );

  it("ligada: mostra o número do servidor (não o do histórico, que tem teto)", async () => {
    responder({ approved_this_month: 73 });
    envolver(true, <ProposalsList canDecide />);
    await screen.findByText("Ligar amanhã");
    expect(screen.getByText("Aceitas no mês")).toBeTruthy();
    expect(screen.getByText("73")).toBeTruthy();
  });

  it("ligada sem o dado: o KPI não aparece", async () => {
    responder({ approved_this_month: null });
    envolver(true, <ProposalsList canDecide />);
    await screen.findByText("Ligar amanhã");
    expect(screen.queryByText("Aceitas no mês")).toBeNull();
  });

  it("desligada: sem o KPI", async () => {
    responder({ approved_this_month: 73 });
    envolver(false, <ProposalsList canDecide />);
    await screen.findByText("Ligar amanhã");
    expect(screen.queryByText("Aceitas no mês")).toBeNull();
  });
});

describe("Alertas — mais antigo sem decisão", () => {
  const item = {
    id: "a1",
    kind: "other",
    severity: "warn",
    title: "Conexão caiu",
    body: null,
    ref_kind: null,
    ref_id: null,
    status: "open",
    created_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    destination: { estado: "indisponivel", orientacao: null },
  };
  beforeEach(() => apiGet.mockReset());

  it("ligada: mostra a idade do aberto mais velho", async () => {
    apiGet.mockResolvedValue({ data: { items: [item], open_count: 1, oldest_open_at: item.created_at } });
    envolver(true, <AgentInboxList canResolve />);
    await screen.findByText("Conexão caiu");
    expect(screen.getByText("Mais antigo sem decisão")).toBeTruthy();
    expect(screen.getByText(/^3 /)).toBeTruthy();
  });

  it("ligada sem aviso aberto: traço, nunca zero", async () => {
    apiGet.mockResolvedValue({ data: { items: [], open_count: 0, oldest_open_at: null } });
    envolver(true, <AgentInboxList canResolve />);
    await screen.findByText("Mais antigo sem decisão");
    expect(screen.getByText("—")).toBeTruthy();
  });

  it("desligada: sem o KPI", async () => {
    apiGet.mockResolvedValue({ data: { items: [item], open_count: 1, oldest_open_at: item.created_at } });
    envolver(false, <AgentInboxList canResolve />);
    await screen.findByText("Conexão caiu");
    expect(screen.queryByText("Mais antigo sem decisão")).toBeNull();
  });
});
