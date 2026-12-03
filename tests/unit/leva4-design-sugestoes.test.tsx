/**
 * Conferência da Leva 4 contra o v49 — painel de IA › Sugestões no padrão do protótipo:
 * selo sob o título, campos em linhas (rótulo à esquerda, valor à direita), seção
 * "Dados que a IA enviou" com rótulos legíveis (o valor bruto continua visível),
 * decisão no rodapé, e as colunas Agente/Quando saem da tabela com o painel aberto.
 *
 * NÃO prova a aparência: jsdom não pinta. A prova visual está nas capturas.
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

const LEAD = "63318202-9049-4ab4-9448-e3f6fc285397";
const confirmacao = (extra: Record<string, unknown>) => ({
  id: "c1",
  tool_name: "crm_close_demand",
  rotulo: "Encerrar o negócio como ganho ou perdido",
  args: { lead_id: LEAD, outcome: "won" },
  rotulos: { lead_id: "Mariana Albuquerque — implante" },
  revisao: "a".repeat(64),
  contato: "Henrique Vieira",
  status: "pending",
  resultado_codigo: null,
  proposed_at: "2026-12-01T10:00:00Z",
  decided_at: null,
  decided_by: null,
  agent_name: "Pós-venda",
  ...extra,
});

function abrir(pendentes: unknown[], historico: unknown[] = []) {
  apiGet.mockImplementation(async (caminho: string) =>
    caminho === "/api/v1/ai/tool-confirmations"
      ? { data: { pending: pendentes, history: historico, pode_decidir: true } }
      : { data: { pending: [], history: [] } },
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
const cabecalhos = () => screen.getAllByRole("columnheader").map((c) => c.textContent);

afterEach(cleanup);
beforeEach(() => apiGet.mockReset());

describe("Sugestões — painel da ação da IA no padrão v49", () => {
  it("selo sob o título, campos em linhas, dados legíveis com o valor bruto, decisão no rodapé", async () => {
    const { container } = abrir([confirmacao({})]);
    const celula = await screen.findByText("Encerrar o negócio como ganho ou perdido");
    expect(cabecalhos()).toEqual(["Sugestão", "Agente", "Quando", "Situação"]);
    fireEvent.click(celula);

    const cabecalho = container.querySelector("[data-rd-painel='cabecalho']") as HTMLElement;
    expect(within(cabecalho).getByText("Nova")).toBeTruthy();

    const campos = container.querySelector("[data-rd-painel='campos']") as HTMLElement;
    expect(within(campos).getByText("Agente")).toBeTruthy();
    expect(within(campos).getByText("Pós-venda")).toBeTruthy();
    expect(within(campos).getByText("Situação")).toBeTruthy();

    const secao = screen.getByText("Dados que a IA enviou").closest("[data-rd-painel='secao']") as HTMLElement;
    const rotulo = within(secao).getByText("Negócio");
    expect(rotulo.getAttribute("title")).toBe("lead_id");
    expect(within(secao).getByText("Mariana Albuquerque — implante")).toBeTruthy();
    expect(within(secao).getByText(LEAD)).toBeTruthy(); // o valor bruto continua visível
    expect(within(secao).getByText("Desfecho")).toBeTruthy();

    const rodape = container.querySelector("[data-rd-painel='rodape']") as HTMLElement;
    expect(within(rodape).getByRole("button", { name: /^Aceitar: / })).toBeTruthy();
    expect(within(rodape).getByRole("button", { name: /^Recusar: / })).toBeTruthy();

    // v49: com o painel aberto, Agente e Quando saem da tabela (senão Situação é cortada)
    expect(cabecalhos()).toEqual(["Sugestão", "Situação"]);
  });

  it("recusar abre a caixa de confirmação (motivo opcional) e dá para voltar", async () => {
    const { container } = abrir([confirmacao({})]);
    fireEvent.click(await screen.findByText("Encerrar o negócio como ganho ou perdido"));
    const rodape = container.querySelector("[data-rd-painel='rodape']") as HTMLElement;
    fireEvent.click(within(rodape).getByRole("button", { name: /^Recusar: / }));
    const caixa = screen.getByRole("alertdialog");
    expect(within(caixa).getByRole("textbox")).toBeTruthy();
    expect(within(caixa).getByRole("button", { name: /Confirmar recusa/ })).toBeTruthy();
    fireEvent.click(within(caixa).getByRole("button", { name: /Cancelar/ }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("não executada: sem rodapé de decisão, e o motivo aparece na seção dos dados", async () => {
    const { container } = abrir([], [confirmacao({ id: "c2", status: "failed", resultado_codigo: "vencida", decided_at: "2026-12-01T11:00:00Z" })]);
    fireEvent.click(await screen.findByText("Encerrar o negócio como ganho ou perdido"));
    expect(container.querySelector("[data-rd-painel='rodape']")).toBeNull();
    const secao = screen.getByText("Dados que a IA enviou").closest("[data-rd-painel='secao']") as HTMLElement;
    expect(within(secao).getByText(/Vencida: pedida há mais de 7 dias/)).toBeTruthy();
  });
});
