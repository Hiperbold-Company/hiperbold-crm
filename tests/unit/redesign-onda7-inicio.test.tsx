/**
 * Onda 7 — Início igual ao protótipo v49 (`Inicio.dc.html`) com a chave ligada.
 *
 * (a) Desligada: a página entrega a tela de antes (checklist sozinho ou painel antigo), sem nenhuma
 *     peça nova e sem nenhuma marca `data-rd-inicio`.
 * (b) Ligada: saudação com a data, "Esconder checklist" e "Novo negócio" no topo, "Pede atenção hoje"
 *     com três cartões alimentados pelas rotas que já existem, "Seus números" com Hoje / 7 dias /
 *     30 dias e os primeiros passos na barra lateral — nos dois estados do checklist.
 *
 * A rede é o único dublê (`apiClient`); hooks e componentes são os de verdade.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/inicio",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
}));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: vi.fn(async () => ({
    id: "user-1",
    idioma: "pt-BR",
    is_platform_admin: false,
    support: false,
    full_name: "Rosana Silva",
  })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: "org-1", role: "admin" })),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock("@/lib/inicio/carregar", () => ({ carregarPrimeirosPassos: vi.fn() }));
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: vi.fn(async () => false) }));
// O diálogo real precisa do AuthProvider; aqui basta provar que o Início o abre no funil padrão.
vi.mock("@/components/kanban/NewLeadDialog", () => ({
  NewLeadDialog: ({ open, pipelineId, stages }: { open: boolean; pipelineId: string; stages: unknown[] }) =>
    open ? <div role="dialog" data-pipeline={pipelineId} data-etapas={stages.length} /> : null,
}));

import { apiClient } from "@/lib/api/client";
import { carregarPrimeirosPassos } from "@/lib/inicio/carregar";
import { primeirosPassos, type DadosDosPrimeirosPassos } from "@/lib/inicio/primeiros-passos";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

import InicioPage from "@/app/app/inicio/page";
import { saudacaoDaHora, tempoDesde } from "@/app/app/inicio/_components/InicioRedesenhado";

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const BASE: DadosDosPrimeirosPassos = {
  compraLigada: false,
  planoAtivo: false,
  emailVerificado: false,
  oQueFaz: "Vendemos móveis",
  fuso: "America/Sao_Paulo",
  whatsappConectado: true,
  agentePublicado: false,
  marcaPorOrganizacaoLigada: false,
  logoDefinido: false,
  followupAtivo: false,
  membrosAtivos: 1,
};

const AGORA = Date.now();
const haHoras = (h: number) => new Date(AGORA - h * 3_600_000).toISOString();

const ATENDIMENTO = {
  janela: { from: "", to: "" },
  fuso: "America/Sao_Paulo",
  cartoes: { atendimentos: 18, atendimentos_anterior: 10, finalizados: 9, em_aberto: 9, aguardando: 7 },
  tempos: { primeira_resposta_seg: 240, resposta_seg: 300, respostas: 40 },
  diario: [],
  mapa_de_calor: [],
  atendentes: [],
};
const NEGOCIOS = {
  janela: { from: "", to: "" },
  moeda: "BRL",
  fuso: "America/Sao_Paulo",
  fora_da_moeda: 0,
  cartoes: {
    criados: { quantidade: 5, valor_cents: 840000 },
    ganhos: { quantidade: 2, valor_cents: 528000 },
    perdidos: { quantidade: 1, valor_cents: 10000 },
    em_aberto: { quantidade: 46, valor_cents: 7135000 },
    carteira: { quantidade: 46, valor_cents: 7135000 },
  },
  diario: [],
  etapas: [],
  funis: [],
  movimentacoes: { total: 0, por_etapa: [] },
  atendentes: [],
};
const CONVERSAS = [
  {
    id: "c-1",
    awaiting_since: haHoras(2),
    last_message_preview: "Oi! Queria saber das turmas",
    contacts: { display_name: "Lucas Almeida" },
  },
  { id: "c-2", awaiting_since: null, last_message_preview: "Obrigado", contacts: { display_name: "Respondido" } },
];
const TAREFAS = [
  { id: "t-1", title: "Reunião de implantação", due_date: haHoras(30), lead_id: "l-9", lead: { title: "Clínica Bem Estar", pipeline_id: "p-1" } },
];
const RADAR = {
  items: [
    { id: "l-1", title: "Proposta", contact_name: "Lima Arquitetura", hours_since_activity: 216, value_cents: 199000, currency: "BRL" },
  ],
  counts: { critico: 1, em_risco: 0, em_voo: 0 },
  total: 12,
  sem_proximo_passo: [],
  total_sem_proximo_passo: 0,
  propostas_vencidas_sem_retomada: [],
  propostas_esperando_revisao: [],
};

function rotear() {
  vi.mocked(apiClient.get).mockImplementation(async (path: string) => {
    if (path.includes("/metrics/atendimento")) return { data: ATENDIMENTO };
    if (path.includes("/metrics/negocios")) return { data: NEGOCIOS };
    if (path.includes("/metrics/origens")) return { data: { total: 0, por_source: [], cortado: { source: false } } };
    if (path.startsWith("/api/v1/conversations")) return { data: CONVERSAS, meta: { has_more: false } };
    if (path.startsWith("/api/v1/tasks")) return { data: { tasks: TAREFAS } };
    if (path.startsWith("/api/v1/leads/at-risk")) return { data: RADAR };
    if (path.startsWith("/api/v1/pipelines/default")) throw new Error("sem funil");
    throw new Error(`rota inesperada ${path}`);
  });
}

async function abrir(dados: DadosDosPrimeirosPassos, ligado: boolean) {
  vi.mocked(redesignNaRequisicao).mockResolvedValue(ligado);
  vi.mocked(carregarPrimeirosPassos).mockResolvedValue(primeirosPassos(dados));
  const ui = await InicioPage();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ProvedorDoRedesign ligado={ligado}>{ui}</ProvedorDoRedesign>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  rotear();
});

describe("Início com a chave DESLIGADA", () => {
  it("com obrigatório faltando: o checklist de antes, sem peça nova nem marca", async () => {
    const { container } = await abrir({ ...BASE, whatsappConectado: false }, false);
    expect(screen.getByRole("heading", { level: 1, name: "Início" })).toBeInTheDocument();
    expect(screen.getByTestId("inicio-progresso")).toHaveTextContent("1 de 2 obrigatórios");
    expect(screen.queryByTestId("inicio-redesenhado")).toBeNull();
    expect(screen.queryByTestId("inicio-atencao")).toBeNull();
    expect(container.querySelector("[data-rd-inicio]")).toBeNull();
    expect(apiClient.get).not.toHaveBeenCalled();
  });

  it("com os obrigatórios cumpridos: o painel antigo, sem peça nova nem marca", async () => {
    const { container } = await abrir(BASE, false);
    expect(await screen.findByTestId("inicio-painel")).toBeInTheDocument();
    expect(screen.queryByTestId("inicio-redesenhado")).toBeNull();
    expect(screen.queryByText("Pede atenção hoje")).toBeNull();
    expect(container.querySelector("[data-rd-inicio]")).toBeNull();
  });
});

describe("Início com a chave LIGADA", () => {
  it("topo do protótipo: saudação com o primeiro nome, data, Esconder checklist e Novo negócio", async () => {
    await abrir(BASE, true);
    const h1 = await screen.findByTestId("inicio-saudacao");
    expect(h1.textContent).toMatch(/^(Bom dia|Boa tarde|Boa noite), Rosana$/);
    expect(screen.getByTestId("inicio-data")).toHaveTextContent(/\d{4}\. Veja o que precisa de você hoje\./);
    expect(screen.getByTestId("inicio-alternar-checklist")).toHaveTextContent("Esconder checklist");
    expect(screen.getByRole("link", { name: /Novo negócio/ })).toBeInTheDocument();
  });

  it("Pede atenção hoje: três cartões com os dados das rotas, só as conversas com cliente esperando", async () => {
    await abrir(BASE, true);
    const conversas = await screen.findByTestId("inicio-atencao-conversas");
    await waitFor(() => expect(within(conversas).getByText("Lucas Almeida")).toBeInTheDocument());
    expect(within(conversas).queryByText("Respondido")).toBeNull();
    expect(screen.getByTestId("inicio-atencao-conversas-total")).toHaveTextContent("1");
    expect(within(conversas).getByText("2 h")).toBeInTheDocument();
    expect(within(conversas).getByRole("link", { name: /Lucas Almeida/ })).toHaveAttribute("href", "/app/inbox/c-1");

    const tarefas = screen.getByTestId("inicio-atencao-tarefas");
    await waitFor(() => expect(within(tarefas).getByText("Reunião de implantação")).toBeInTheDocument());
    expect(within(tarefas).getByText("1 dia")).toBeInTheDocument();
    expect(within(tarefas).getByRole("link", { name: "Ver todas as tarefas" })).toHaveAttribute("href", "/app/tasks");

    const parados = screen.getByTestId("inicio-atencao-parados");
    await waitFor(() => expect(screen.getByTestId("inicio-atencao-parados-total")).toHaveTextContent("12"));
    expect(within(parados).getByText("9 dias")).toBeInTheDocument();
    expect(within(parados).getByRole("link", { name: "Ver no funil" })).toHaveAttribute("href", "/app/kanban");

    // 1 conversa + 1 tarefa + 12 negócios
    expect(await screen.findByText(/14 itens esperando por você/)).toBeInTheDocument();
    expect(apiClient.get).toHaveBeenCalledWith(expect.stringContaining("/api/v1/leads/at-risk?min_hours=168"));
  });

  it("Seus números: seis indicadores e o período muda a consulta", async () => {
    await abrir(BASE, true);
    await waitFor(() => expect(screen.getByTestId("inicio-numero-atendimentos")).toHaveTextContent("18"));
    expect(screen.getByTestId("inicio-numero-aguardando")).toHaveTextContent("7");
    expect(screen.getByTestId("inicio-numero-primeira")).toHaveTextContent("1ª resposta (média)");
    expect(screen.getByTestId("inicio-numero-criados")).toHaveTextContent("5");
    expect(screen.getByTestId("inicio-numero-ganhos")).toHaveTextContent("2");
    expect(screen.getByTestId("inicio-numero-carteira")).toHaveTextContent("46");

    const grupo = screen.getByRole("group", { name: "Período" });
    expect(within(grupo).getByRole("button", { name: "Hoje" })).toHaveAttribute("aria-pressed", "true");
    const antes = vi.mocked(apiClient.get).mock.calls.length;
    await userEvent.click(within(grupo).getByRole("button", { name: "7 dias" }));
    expect(within(grupo).getByRole("button", { name: "7 dias" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(vi.mocked(apiClient.get).mock.calls.length).toBeGreaterThan(antes));
    expect(screen.getByTestId("inicio-ver-metricas").getAttribute("href")).toContain("/app/metrics");
  });

  it("primeiros passos na barra lateral, mesmo com obrigatório faltando, e o X recolhe", async () => {
    await abrir({ ...BASE, whatsappConectado: false }, true);
    const barra = await screen.findByTestId("inicio-barra-lateral");
    expect(within(barra).getByRole("heading", { name: "Primeiros passos" })).toBeInTheDocument();
    expect(within(barra).getByTestId("inicio-progresso")).toHaveTextContent("1 de 2 obrigatórios");
    expect(screen.getByTestId("inicio-atencao")).toBeInTheDocument();

    await userEvent.click(within(barra).getByRole("button", { name: "Esconder checklist" }));
    expect(screen.queryByTestId("inicio-barra-lateral")).toBeNull();
    expect(screen.getByTestId("inicio-alternar-checklist")).toHaveTextContent("Exibir checklist");
    expect(window.localStorage.getItem("inicio-checklist-escondido")).toBe("1");
  });
});

describe("Início ligado: casos de borda", () => {
  it("escolha antiga de esconder não esconde o checklist com obrigatório faltando", async () => {
    window.localStorage.setItem("inicio-checklist-escondido", "1");
    await abrir({ ...BASE, whatsappConectado: false }, true);
    await waitFor(() => expect(screen.getByTestId("inicio-barra-lateral")).toBeInTheDocument());
    expect(screen.getByTestId("inicio-alternar-checklist")).toHaveTextContent("Esconder checklist");
  });

  it("com os obrigatórios cumpridos a escolha de esconder é respeitada", async () => {
    window.localStorage.setItem("inicio-checklist-escondido", "1");
    await abrir(BASE, true);
    await waitFor(() => expect(screen.queryByTestId("inicio-barra-lateral")).toBeNull());
    expect(screen.getByTestId("inicio-alternar-checklist")).toHaveTextContent("Exibir checklist");
  });

  it("Novo negócio abre o diálogo de sempre no funil padrão", async () => {
    vi.mocked(apiClient.get).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/v1/pipelines/default")) {
        return { data: { pipeline: { id: "p-1", settings: {} }, stages: [{ id: "s-1", name: "Novo", is_won: false, is_lost: false }] } };
      }
      if (path.includes("/metrics/atendimento")) return { data: ATENDIMENTO };
      if (path.includes("/metrics/negocios")) return { data: NEGOCIOS };
      if (path.startsWith("/api/v1/conversations")) return { data: [], meta: { has_more: false } };
      if (path.startsWith("/api/v1/tasks")) return { data: { tasks: [] } };
      if (path.startsWith("/api/v1/leads/at-risk")) return { data: RADAR };
      return { data: {} };
    });
    await abrir(BASE, true);
    const botao = await screen.findByTestId("inicio-novo-negocio");
    await userEvent.click(botao);
    const dialogo = await screen.findByRole("dialog");
    expect(dialogo).toHaveAttribute("data-pipeline", "p-1");
    expect(dialogo).toHaveAttribute("data-etapas", "1");
  });
});

describe("contas puras", () => {
  it("saudação pela hora", () => {
    expect(saudacaoDaHora(8)).toBe("Bom dia");
    expect(saudacaoDaHora(14)).toBe("Boa tarde");
    expect(saudacaoDaHora(21)).toBe("Boa noite");
    expect(saudacaoDaHora(2)).toBe("Boa noite");
  });
  it("tempo curto", () => {
    const t = (s: string) => s;
    expect(tempoDesde(0, 40 * 60_000, t)).toBe("40 min");
    expect(tempoDesde(0, 5 * 3_600_000, t)).toBe("5 h");
    expect(tempoDesde(0, 26 * 3_600_000, t)).toBe("1 dia");
    expect(tempoDesde(0, 21 * 86_400_000, t)).toBe("21 dias");
  });
});
