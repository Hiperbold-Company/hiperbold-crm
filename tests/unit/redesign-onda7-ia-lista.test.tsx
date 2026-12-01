/**
 * AS CINCO TELAS DE IA NO PADRÃO LISTA DA ONDA 7 (Ações da IA, Alertas, Casos,
 * Decisões rápidas, Evolução da IA). Desligado, a tela de sempre; ligado, o
 * cabeçalho do v49 (título, subtítulo, números pequenos à direita), busca com
 * "N de N" e a tabela. Nada é inventado: colunas do protótipo sem dado no banco
 * (usos no mês, agente, contato, acertos, nota por agente) ficam de fora.
 *
 * NÃO prova a aparência: jsdom não pinta.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const h = vi.hoisted(() => ({
  skills: { installed: [] as unknown[], catalog: [] as unknown[] },
  inbox: { items: [] as unknown[], open_count: 0 },
  casos: { cases: [] as unknown[], open_count: 0 },
  jev: { dados: null as unknown },
  evolucao: null as unknown,
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/app/ai",
  useSearchParams: () => null,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermission: () => true }));
vi.mock("@/hooks/ai/useSkills", () => ({
  useSkills: () => ({ data: h.skills }),
  useInstallSkill: () => ({ mutate: vi.fn(), isPending: false }),
  useUninstallSkill: () => ({ mutate: vi.fn(), isPending: false }),
  useImportSkill: () => ({ mutate: vi.fn(), isPending: false }),
  useLigarSkill: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/app/app/ai/skills/_components/EditorDeSkill", () => ({ EditorDeSkill: () => null }));
vi.mock("@/hooks/ai/useConfirmacoesDeFerramenta", () => ({
  useFerramentasDeConfirmacao: (inicial?: unknown) => ({ data: inicial }),
  useMarcarConfirmacao: () => ({ mutate: vi.fn(), isPending: false }),
  useConfirmacoesDeFerramenta: () => ({ data: undefined }),
  useDecidirConfirmacao: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/ai/useAgentInbox", () => ({
  useAgentInbox: () => ({
    data: h.inbox,
    error: null,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
    isFetching: false,
    podeConsultar: true,
  }),
  useUpdateInboxItem: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useResolveAllInboxItems: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
}));
vi.mock("@/hooks/ai/useCases", () => ({ useCases: () => ({ isLoading: false, data: h.casos }) }));
vi.mock("@/app/app/ai/cases/_components/CaseDetail", () => ({
  CaseDetail: ({ caseId }: { caseId: string | null }) => <div>detalhe-{caseId}</div>,
}));
vi.mock("@/app/app/ai/providers/_components/CartaoDoJev", () => ({
  useDadosDoJev: () => ({ dados: h.jev.dados, erro: null, recarregar: vi.fn() }),
  CartaoDoJev: () => <div>cartao-do-jev</div>,
}));
vi.mock("@/components/ajuda/LinkDeAjudaDaTela", () => ({ LinkDeAjudaDaTela: () => null }));
vi.mock("@/hooks/ai/useEvolution", () => ({
  useEvolution: () => ({ data: h.evolucao, error: null }),
}));
vi.mock("@/components/ai/EvolutionGaps", () => ({ EvolutionGaps: () => null }));
vi.mock("@/components/ai/EvolutionTimeline", () => ({ EvolutionTimeline: () => null }));

import { SkillsClient } from "@/app/app/ai/skills/_client";
import { AgentInboxList } from "@/app/app/ai/inbox/_components/AgentInboxList";
import { CaseList } from "@/app/app/ai/cases/_components/CaseList";
import { PainelDoJev } from "@/app/app/ai/jev/_components/PainelDoJev";
import { EvolutionClient } from "@/app/app/ai/evolution/_client";

function envolver(ui: ReactNode, ligado: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const miolo = <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
  return render(ligado ? <ProvedorDoRedesign ligado>{miolo}</ProvedorDoRedesign> : miolo);
}

const agora = new Date().toISOString();

beforeEach(() => {
  h.skills = {
    installed: [
      {
        name: "agendamento",
        description: "Marca horário",
        version_id: "v1",
        source: "catalog",
        versao_nova_catalogo: false,
        comparativo: null,
        updated_at: agora,
      },
    ],
    catalog: [{ name: "objecao-preco", description: "Contorna objeção de preço" }],
  };
  h.inbox = {
    open_count: 2,
    items: [
      {
        id: "a1", kind: "handoff", severity: "critical", title: "Cliente irritado", body: "Pediu reembolso",
        ref_kind: null, ref_id: null, status: "open", created_at: agora,
        destination: { estado: "disponivel", rotulo: "Abrir conversa", href: "/app/inbox" },
      },
      {
        id: "a2", kind: "job_dead", severity: "info", title: "Tarefa falhou", body: null,
        ref_kind: null, ref_id: null, status: "open", created_at: agora,
        destination: { estado: "indisponivel", orientacao: null },
      },
    ],
  };
  h.casos = {
    open_count: 1,
    cases: [
      {
        id: "c1", title: "Desconto acima da alçada", summary: "s", blocker: "b", status: "awaiting_human",
        kind: "outro", opened_at: agora, conversation_id: "cv1", contact_name: "Marina Teixeira", contact_phone: null,
      },
    ],
  };
  h.jev = {
    dados: {
      config: { ligado: false, modo: "observacao", aceite: null },
      numeros: { decisoes: 7 },
      tarefas: [{ id: "x" }, { id: "y" }],
    },
  };
  h.evolucao = {
    range: { from: "2026-11-01", to: "2026-11-27" },
    learned: { memory_entries: 4, proposals_applied: 2, skills_installed: 1, timeline: [] },
    activity: {
      series: { skill_activations: [], router_decisions: [], knowledge_searches: [], knowledge_searches_equipe: [] },
      by_skill: {},
      by_intent: {},
    },
    outcome: { stage_transitions: 0, won: 0, lost: 0, handoff_rate: 0.17, cost_cents: 0, messages_received: 10 },
    gaps: { unmapped_agent_steps: [], pipelines_examined: 0 },
  };
});
afterEach(cleanup);

describe("Ações da IA — onda 7", () => {
  it("desligado: os cartões de sempre, sem tabela", () => {
    envolver(<SkillsClient initialState={h.skills as never} />, false);
    expect(screen.getByText("Skills instaladas")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(/de 2 ações/)).toBeNull();
  });

  it("ligado: tabela com instaladas e catálogo, pílulas, 'N de N' e os números do cabeçalho", () => {
    envolver(<SkillsClient initialState={h.skills as never} />, true);
    expect(screen.queryByText("Skills instaladas")).toBeNull();
    // Leva 4: a coluna Confirmação entra; o estado da linha é UM só (o selo de Status), e a
    // chave liga/desliga mora no painel da linha.
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Ação", "Agentes", "Confirmação", "Usos no mês", "Status",
    ]);
    // Nome legível na tabela (o técnico fica no painel).
    expect(screen.getByText("Agendamento")).toBeTruthy();
    expect(screen.getByText("Objecao preco")).toBeTruthy();
    expect(screen.queryByText("objecao-preco")).toBeNull();
    expect(screen.getByText("2 de 2 ações")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Enviar skill/ })).toBeTruthy();
    // A função continua alcançável: instalar mora no painel da linha.
    fireEvent.click(screen.getByText("Objecao preco"));
    expect(screen.getByRole("button", { name: "Instalar" })).toBeTruthy();
    expect(screen.getByText("objecao-preco")).toBeTruthy();
  });
});

describe("Alertas — onda 7", () => {
  it("desligado: a lista de sempre, com abas e sem tabela", () => {
    envolver(<AgentInboxList canResolve />, false);
    expect(screen.getByRole("tab", { name: /Abertos/ })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("ligado: tabela Alerta/Agente/Contato/Gravidade/Quando, pílulas por gravidade e ação de resolver", () => {
    envolver(<AgentInboxList canResolve lembrete={<p>cartao-lembrete</p>} />, true);
    expect(screen.getByRole("heading", { level: 1, name: "Alertas" })).toBeTruthy();
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Alerta", "Agente", "Contato", "Gravidade", "Quando", "Ações",
    ]);
    expect(screen.getByText("2 de 2 alertas")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Marcar resolvido/ })).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Abrir conversa" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Crítico/ }));
    expect(screen.getByText("1 de 2 alertas")).toBeTruthy();
    expect(screen.queryByText("Tarefa falhou")).toBeNull();
    // O lembrete de caso parado fica em "Mais opções".
    expect(screen.getByText("Mais opções")).toBeTruthy();
  });
});

describe("Casos — onda 7", () => {
  it("desligado: lista e painel lado a lado, sem tabela", () => {
    envolver(<CaseList />, false);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByTestId("case-list")).toBeTruthy();
  });

  it("ligado: tabela Contato/Assunto/Status/Desfecho/Duração/Quando; clicar abre o detalhe do caso", () => {
    envolver(<CaseList />, true);
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Contato", "Assunto", "Status", "Desfecho", "Duração", "Quando",
    ]);
    expect(screen.getByText("Marina Teixeira")).toBeTruthy();
    expect(screen.getByText("1 de 1 casos")).toBeTruthy();
    fireEvent.click(screen.getByText("Marina Teixeira"));
    expect(screen.getByText("detalhe-c1")).toBeTruthy();
  });
});

describe("Decisões rápidas (Jev) — onda 7", () => {
  it("desligado: o cabeçalho de sempre, sem faixa de aviso", () => {
    envolver(<PainelDoJev />, false);
    expect(screen.getByText("cartao-do-jev")).toBeTruthy();
    expect(screen.queryByText(/precisa ser ligado por um administrador antes de funcionar/)).toBeNull();
  });

  it("ligado: faixa de recurso desligado, números reais e o cartão mantido", () => {
    envolver(<PainelDoJev />, true);
    expect(screen.getByText(/Este recurso precisa ser ligado por um administrador antes de funcionar/)).toBeTruthy();
    expect(screen.getByText("Decisões no período")).toBeTruthy();
    expect(screen.getByText("7")).toBeTruthy();
    expect(screen.getByText("cartao-do-jev")).toBeTruthy();
  });
});

describe("Evolução da IA — onda 7", () => {
  it("desligado: o cartão 'Período analisado' de sempre, sem números no cabeçalho", () => {
    envolver(<EvolutionClient defaultRange={{ from: "2026-11-01", to: "2026-11-27" }} />, false);
    expect(screen.getByText("Período analisado")).toBeTruthy();
    expect(document.querySelector('[data-rd-lista="resumo-compacto"]')).toBeNull();
  });

  it("ligado: título, números reais à direita e datas na barra; os blocos seguem abaixo", () => {
    envolver(<EvolutionClient defaultRange={{ from: "2026-11-01", to: "2026-11-27" }} />, true);
    expect(screen.getByRole("heading", { level: 1, name: "Evolução da IA" })).toBeTruthy();
    expect(document.querySelector('[data-rd-lista="resumo-compacto"]')).toBeTruthy();
    expect(screen.getByText("Regras que você ensinou", { selector: "span" })).toBeTruthy();
    expect(screen.getByLabelText("De")).toBeTruthy();
    expect(screen.queryByText("Período analisado")).toBeNull();
    expect(screen.getByText("O que seu agente aprendeu")).toBeTruthy();
  });
});
