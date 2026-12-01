/**
 * ONDA 7 — as quatro telas de IA no padrão lista do protótipo v49 (Execuções,
 * Ferramentas externas, Memória, Sugestões da IA).
 *
 * (a) Desligada: a tela de sempre (sem tabela, sem `data-rd-selo`).
 * (b) Ligada: ListaPadrao (título, busca, pílulas com contagem, "N de N",
 *     colunas do protótipo que têm dado) e o que a tela fazia continua
 *     alcançável (painel da linha, "Mais opções").
 *
 * NÃO prova a aparência: jsdom não pinta.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

import { McpClient } from "@/app/app/ai/mcp/_client";
import { OrgMemoryClient } from "@/app/app/ai/memory/_client";
import { ProposalsList } from "@/app/app/ai/proposals/_components/ProposalsList";
import { ExecucoesDeIa } from "@/app/app/ai/runs/_components/ExecucoesDeIa";
import type { ConexaoPublica } from "@/lib/ai/mcp-externo/tipos";
import type { OrgMemoryState } from "@/hooks/ai/useOrgMemory";

function envolver(ligado: boolean, filho: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const miolo = <QueryClientProvider client={qc}>{filho}</QueryClientProvider>;
  return render(ligado ? <ProvedorDoRedesign ligado>{miolo}</ProvedorDoRedesign> : miolo);
}

const cabecalhos = () => screen.getAllByRole("columnheader").map((c) => c.textContent);

afterEach(cleanup);

// ─── Execuções ──────────────────────────────────────────────────────────────
describe("Execuções — onda 7", () => {
  const base = {
    purpose: "x",
    provider: "openrouter",
    provedorRotulo: "OpenRouter",
    model: "openai/gpt-6",
    error_code: null,
    error_message: null,
    http_status: null,
    consequencia: null,
    oQueFazer: null,
    porQueEsteModelo: null,
    input_tokens: 10,
    output_tokens: 5,
    cost_cents: null,
  };
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: {
                execucoes: [
                  { ...base, id: "r1", pontoRotulo: "Escolher qual agente atende", status: "ok", latency_ms: 1200, created_at: "2026-11-20T15:00:00Z" },
                  {
                    ...base,
                    id: "r2",
                    pontoRotulo: "Responder o cliente",
                    status: "erro",
                    latency_ms: null,
                    created_at: "2026-11-20T16:00:00Z",
                    consequencia: "A conversa ficou sem resposta.",
                    oQueFazer: "Confira a chave em Credenciais.",
                  },
                ],
                resumo: { total: 2, erros: 1, porCodigo: [{ codigo: "auth", quantas: 1, oQueFazer: "Confira a chave em Credenciais." }] },
              },
            }),
            { status: 200 },
          ),
      ),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("desligada: cartões de sempre, sem tabela nem selo", async () => {
    envolver(false, <ExecucoesDeIa />);
    await screen.findByTestId("execucao-r1");
    expect(screen.queryByRole("table")).toBeNull();
    expect(document.querySelector("[data-rd-selo]")).toBeNull();
    expect(screen.getByTestId("filtro-erros")).toBeTruthy();
  });

  it("ligada: KPIs reais, pílulas com contagem, colunas e 'N de N'; falha detalhada no painel", async () => {
    envolver(true, <ExecucoesDeIa />);
    await screen.findByText("Escolher qual agente atende");
    expect(cabecalhos()).toEqual(["O que fez", "Agente", "Modelo", "Resultado", "Duração", "Quando"]);
    expect(screen.getByText("50%")).toBeTruthy(); // 1 de 2 deram certo
    expect(screen.getByRole("button", { name: /Falhou\s*1/ })).toBeTruthy();
    expect(screen.getByText("2 de 2 execuções")).toBeTruthy();
    expect(screen.getByText("1 s")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Falhou\s*1/ }));
    expect(screen.getByText("1 de 2 execuções")).toBeTruthy();
    fireEvent.click(screen.getByText("Responder o cliente"));
    expect(screen.getByTestId("consequencia").textContent).toContain("A conversa ficou sem resposta.");
    expect(screen.getByTestId("o-que-fazer")).toBeTruthy();
  });
});

// ─── Ferramentas externas ───────────────────────────────────────────────────
describe("Ferramentas externas — onda 7", () => {
  const conexao = (id: string, nome: string, extra: Partial<ConexaoPublica> = {}): ConexaoPublica => ({
    id,
    apelido: nome.toLowerCase().slice(0, 4),
    nome,
    url: `https://${id}.exemplo.com/…`,
    tem_cabecalho: true,
    cabecalho_nome: "Authorization",
    ativa: true,
    ferramentas: [],
    ferramentas_atualizadas_em: null,
    ultimo_erro: null,
    atualizada_em: "2026-11-20T10:00:00Z",
    ...extra,
  });
  const dados = [conexao("a", "Estoque"), conexao("b", "Boletos", { ultimo_erro: "timeout" })];

  it("desligada: cartões de sempre, sem tabela", () => {
    envolver(false, <McpClient initialData={dados} canWrite />);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("Conectar servidor MCP")).toBeTruthy();
    expect(document.querySelector("[data-rd-selo]")).toBeNull();
  });

  it("ligada: tabela com status, pílulas, 'N de N' e cartão da conexão no painel", () => {
    envolver(true, <McpClient initialData={dados} canWrite />);
    expect(cabecalhos()).toEqual(["Ferramenta", "Endereço", "Agentes", "Última chamada", "Status"]);
    expect(screen.getByText("2 de 2 itens")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Com erro\s*1/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Conectar servidor MCP/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Com erro\s*1/ }));
    expect(screen.getByText("1 de 2 itens")).toBeTruthy();
    fireEvent.click(screen.getByText("Boletos"));
    const painel = screen.getByRole("dialog");
    expect(painel.textContent).toContain("timeout");
    expect(painel.textContent).toContain("Atualizar ferramentas");
  });

  it("ligada, sem conexões: estado vazio com a explicação", () => {
    envolver(true, <McpClient initialData={[]} canWrite />);
    expect(screen.getByText("Nenhuma conexão MCP cadastrada ainda")).toBeTruthy();
  });
});

// ─── Memória ────────────────────────────────────────────────────────────────
describe("Memória — onda 7", () => {
  const estado: OrgMemoryState = {
    document: null,
    versions: [],
    entries: [
      { id: "e1", title: "Clientes de SP perguntam frete primeiro", body: "Responder o frete antes.", source: "manual", status: "active", created_at: "2026-11-01T10:00:00Z", valid_until: null },
      { id: "e2", title: "Clínica fecha às quartas", body: "Fecha às quartas à tarde.", source: "agent", status: "proposed", created_at: "2026-11-02T10:00:00Z", valid_until: null },
    ],
  };

  it("desligada: documento e aprendizados em cartões, sem tabela", () => {
    envolver(false, <OrgMemoryClient initialState={estado} />);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("Documento da organização")).toBeTruthy();
    expect(document.querySelector("[data-rd-selo]")).toBeNull();
  });

  it("ligada: tabela de aprendizados, pílulas, documento em 'Mais opções' e aprovação no painel", () => {
    envolver(true, <OrgMemoryClient initialState={estado} />);
    expect(cabecalhos()).toEqual(["Aprendizado", "De onde veio", "Agente", "Vale até", "Status"]);
    expect(screen.getByText("2 de 2 aprendizados")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Aguardando sua revisão\s*1/ })).toBeTruthy();
    expect(document.querySelector("details[data-rd-memoria='mais-opcoes']")?.textContent).toContain(
      "Documento da organização",
    );
    fireEvent.click(screen.getByText("Clínica fecha às quartas"));
    expect(screen.getByRole("button", { name: "Aprovar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Arquivar/ })).toBeTruthy();
  });

  it("ligada: 'Novo aprendizado' abre o formulário de sempre", () => {
    envolver(true, <OrgMemoryClient initialState={estado} />);
    fireEvent.click(screen.getByRole("button", { name: /Novo aprendizado/ }));
    expect(screen.getByLabelText("Título")).toBeTruthy();
  });
});

// ─── Sugestões da IA ────────────────────────────────────────────────────────
describe("Sugestões da IA — onda 7", () => {
  beforeEach(() => {
    apiGet.mockReset();
    // A segunda fonte da tela (sugestões de etiqueta da IA, 1046) tem rota própria:
    // sem esta separação ela recebia o payload das próximas ações e duplicava a contagem.
    apiGet.mockImplementation(async (caminho: string) =>
      // A terceira (ações de ferramenta que pedem confirmação, 1049) também.
      caminho === "/api/v1/tag-suggestions" || caminho === "/api/v1/ai/tool-confirmations"
        ? { data: { pending: [], history: [] } }
        : PROXIMAS_ACOES,
    );
  });
  const PROXIMAS_ACOES = {
      data: {
        pending: [
          { lead_id: "l1", lead_title: "Maria", stage_name: "Proposta", contact_name: "Maria Souza", next_action: "Ligar amanhã", seq: 1, proposed_at: "2026-11-20T10:00:00Z" },
        ],
        history: [
          { activity_id: "h1", lead_id: "l2", lead_title: "João", decision: "dismiss", next_action: "Mandar e-mail", decided_by: "Ana", decided_at: "2026-11-19T10:00:00Z" },
        ],
      },
  };

  it("desligada: abas Aguardando decisão / Já decididas, sem tabela", async () => {
    envolver(false, <ProposalsList canDecide />);
    await screen.findByText("Ligar amanhã");
    expect(screen.getByRole("tab", { name: /Aguardando decisão/ })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("ligada: tabela única com Nova/Aceita/Recusada (vocabulário do v49), 'N de N' e Aceitar/Recusar no painel", async () => {
    envolver(true, <ProposalsList canDecide />);
    await screen.findByText("Ligar amanhã");
    expect(cabecalhos()).toEqual(["Sugestão", "Agente", "Quando", "Situação"]);
    expect(screen.getByText("2 de 2 sugestões")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Aceita\s*0/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Aprovada|Ignorada/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Recusada\s*1/ }));
    await waitFor(() => expect(screen.getByText("1 de 2 sugestões")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Todos/ }));
    fireEvent.click(screen.getByText("Ligar amanhã"));
    expect(screen.getByRole("button", { name: /Aceitar: Ligar amanhã/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Recusar: Ligar amanhã/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Ignorar: / })).toBeNull();
  });
});
