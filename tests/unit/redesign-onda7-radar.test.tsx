/**
 * ONDA 7 DO REDESIGN — Radar (/app/radar) igual ao protótipo v49
 * (Radar.dc.html).
 *
 * (a) Chave DESLIGADA: o `RiskRadarList` sai com o MESMO HTML de antes da onda
 *     (o retrato em `__snapshots__` foi gravado contra o código anterior à
 *     extração de `AvisosDoRadar`) e só pede `/api/v1/leads/at-risk`, sem
 *     parâmetro — nenhuma requisição nova.
 * (b) Chave LIGADA: a página monta o `RadarRedesenhado`, com filtros, legenda,
 *     três cartões de resumo, a contagem e os cartões do protótipo.
 *
 * A fronteira dublada é a rede (`apiClient`), não o código da tela.
 */
import fs from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { RadarRedesenhado, quemFalouPorUltimo, responsavelDoCartao, totalPorMoeda } from "@/app/app/radar/_components/RadarRedesenhado";
import { RiskRadarList } from "@/app/app/radar/_components/RiskRadarList";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const AGORA = Date.parse("2026-11-26T12:00:00Z");

const LEAD_VELHO = {
  id: "l-1",
  title: "Renovação · Souza Imóveis",
  contact_id: "c-1",
  contact_name: "Rafael Souza",
  owner_user_id: "u-2",
  owner_kind: "user",
  owner_agent_id: null,
  owner_agent_name: null,
  assignee_kind: "user",
  last_activity_at: "2026-11-20T06:00:00Z",
  hours_since_activity: 150,
  risk: "critico",
  in_flight: false,
  next_followup_at: null,
  conversation_id: "conv-1",
  pipeline_id: "p-1",
  value_cents: 240000,
  currency: "BRL",
};
const LEAD_NOVO = {
  ...LEAD_VELHO,
  id: "l-2",
  title: "Plano anual",
  contact_id: "c-2",
  contact_name: "Mariana Alves",
  owner_user_id: null,
  owner_kind: null,
  assignee_kind: null,
  hours_since_activity: 30,
  risk: "em_risco",
  conversation_id: null,
  value_cents: 100000,
};

const RADAR = {
  // A rota ordena por risco; a tela reordena da mais antiga para a mais recente.
  items: [LEAD_NOVO, LEAD_VELHO],
  counts: { critico: 1, em_risco: 1, em_voo: 0 },
  total: 2,
  sem_proximo_passo: [
    {
      id: "d-1",
      contact_id: "c-9",
      contact_name: "Henrique Vieira",
      aberta_em: "2026-11-23T00:00:00Z",
      horas_aberta: 67,
      origem: "ui",
      conversation_id: null,
    },
  ],
  total_sem_proximo_passo: 1,
  propostas_vencidas_sem_retomada: [],
  propostas_esperando_revisao: [],
};

const CONVERSA = {
  id: "conv-1",
  channel_session_id: "cs-1",
  channel_sessions: { display_name: "WhatsApp Suporte", phone_number: null, label_color: null },
  assigned_to_user_id: "u-2",
  assigned_to_user_name: "Diego Matos",
  last_inbound_at: "2026-11-20T06:00:00Z",
  last_outbound_at: "2026-11-19T06:00:00Z",
  last_message_preview: "Pode me mandar o boleto de novo?",
};

const MEMBROS = [
  { user_id: "u-1", role: "admin", full_name: "Rosana Silva" },
  { user_id: "u-2", role: "agent", full_name: "Diego Matos" },
];

function rede() {
  vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
    if (url.startsWith("/api/v1/leads/at-risk")) return { data: RADAR };
    if (url === "/api/v1/conversations/conv-1") return { data: CONVERSA };
    if (url === "/api/v1/team/assignable") return { data: MEMBROS };
    throw new Error(`requisição inesperada: ${url}`);
  });
  vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
}

function montar(filho: ReactNode, ligado: boolean | null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      {ligado === null ? filho : <ProvedorDoRedesign ligado={ligado}>{filho}</ProvedorDoRedesign>}
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA);
  rede();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Radar com a chave DESLIGADA: a tela de sempre", () => {
  it.each([
    ["sem provedor", null],
    ["chave desligada", false],
  ] as const)("%s: o HTML é o de antes e só o radar é pedido", async (_n, ligado) => {
    const { container } = montar(<RiskRadarList />, ligado);
    await screen.findByText("Henrique Vieira");
    expect(container.innerHTML).toMatchSnapshot();
    expect(vi.mocked(apiClient.get).mock.calls.map((c) => c[0])).toEqual(["/api/v1/leads/at-risk"]);
  });

  it("a página só monta o Radar redesenhado atrás da chave", () => {
    const fonte = fs.readFileSync(path.join(process.cwd(), "app/app/radar/page.tsx"), "utf8");
    expect(fonte).toContain("const ligado = await redesignNaRequisicao();");
    const i = fonte.indexOf("if (ligado) {");
    const fim = fonte.indexOf("<RiskRadarList />");
    expect(i).toBeGreaterThan(0);
    expect(fonte.indexOf("<RadarRedesenhado />")).toBeGreaterThan(i);
    expect(fonte.indexOf("<RadarRedesenhado />")).toBeLessThan(fim);
    // O ramo desligado é o de sempre: título e subtítulo antigos.
    expect(fonte.slice(fonte.lastIndexOf("return ("))).toContain('t("Radar de risco")');
  });
});

describe("Radar com a chave LIGADA: as peças do protótipo", () => {
  async function abrir() {
    const r = montar(<RadarRedesenhado />, true);
    await screen.findByText("Pode me mandar o boleto de novo?");
    return r;
  }

  it("filtros Responsável, Conexão e Parado há mais de, e a legenda", async () => {
    await abrir();
    const filtros = screen.getByTestId("radar-filtros");
    const resp = within(filtros).getByLabelText("Responsável") as HTMLSelectElement;
    expect([...resp.options].map((o) => o.textContent)).toEqual(["Todos", "Rosana Silva", "Diego Matos", "Sem responsável"]);
    const con = within(filtros).getByLabelText("Conexão") as HTMLSelectElement;
    expect([...con.options].map((o) => o.textContent)).toEqual(["Todas", "WhatsApp Suporte"]);
    const dias = within(filtros).getByLabelText("Parado há mais de") as HTMLSelectElement;
    expect([...dias.options].map((o) => o.textContent)).toEqual(["1 dia", "3 dias", "7 dias"]);
    const legenda = screen.getByTestId("radar-legenda");
    expect(legenda.textContent).toContain("Mais de 1 dia");
    expect(legenda.textContent).toContain("Mais de 3 dias");
  });

  it("três cartões de resumo e a contagem", async () => {
    await abrir();
    const cartoes = screen.getAllByTestId("radar-resumo-cartao").map((c) => c.textContent ?? "");
    expect(cartoes).toHaveLength(3);
    expect(cartoes[0]).toBe("2esfriando");
    expect(cartoes[1]).toBe("1sem resposta há mais de 3 dias");
    expect(cartoes[2]).toMatch(/3\.400,00.*em negócios parados$/);
    expect(screen.getByTestId("radar-contagem-texto").textContent).toBe(
      "2 conversas, da mais antiga para a mais recente",
    );
  });

  it("cartões da mais antiga para a mais recente, com as peças do protótipo e borda pela idade", async () => {
    await abrir();
    const [velho, novo] = screen.getAllByTestId("radar-item");
    expect(velho?.getAttribute("aria-label")).toBe("Rafael Souza, parado há 6 dias");
    expect(velho?.getAttribute("data-grave")).toBe("sim");
    expect(velho?.className).toContain("border-l-error");
    expect(novo?.getAttribute("data-grave")).toBe("nao");
    expect(novo?.className).toContain("border-l-warning");

    const v = within(velho as HTMLElement);
    expect(v.getByText("RS")).toBeTruthy();
    expect(v.getByText("WhatsApp Suporte")).toBeTruthy();
    expect(v.getByText("Rafael:")).toBeTruthy();
    expect(v.getByText(/2\.400,00/)).toBeTruthy();
    expect(v.getByText("Renovação · Souza Imóveis")).toBeTruthy();
    expect(v.getByText("Parado há 6 dias")).toBeTruthy();
    expect(v.getByTestId("radar-assignee").textContent).toContain("Diego Matos");
    expect(v.getByRole("link", { name: "Responder" }).getAttribute("href")).toBe("/app/inbox?id=conv-1");
    const passar = v.getByLabelText("Passar para… Rafael Souza") as HTMLSelectElement;
    // Quem já atende não aparece como destino.
    expect([...passar.options].map((o) => o.textContent)).toEqual(["Passar para…", "Rosana Silva"]);
    expect(v.queryByText("Agendar retomada")).toBeNull();
    expect(v.queryByText("Dispensar")).toBeNull();

    // Sem conversa: Responder cai no quadro, sem "Passar para…", sem responsável.
    const n = within(novo as HTMLElement);
    expect(n.getByRole("link", { name: "Responder" }).getAttribute("href")).toBe("/app/pipelines/p-1?lead=l-2");
    expect(n.queryByTestId("radar-passar")).toBeNull();
    expect(n.getByTestId("radar-assignee").textContent).toContain("Sem responsável");
    expect(n.getByText("Parado há 1 dia")).toBeTruthy();
  });

  it("as três listas paralelas do radar continuam alcançáveis", async () => {
    await abrir();
    expect(screen.getByTestId("radar-sem-proximo-passo").textContent).toContain("Henrique Vieira");
  });

  it("Parado há mais de 3 dias pede a rota com min_hours=72", async () => {
    await abrir();
    fireEvent.change(screen.getByLabelText("Parado há mais de"), { target: { value: "3" } });
    await waitFor(() =>
      expect(vi.mocked(apiClient.get).mock.calls.map((c) => c[0])).toContain("/api/v1/leads/at-risk?min_hours=72"),
    );
  });

  it("filtro de responsável e de conexão filtram os cartões", async () => {
    await abrir();
    fireEvent.change(screen.getByLabelText("Responsável"), { target: { value: "sem" } });
    expect(screen.getAllByTestId("radar-item").map((c) => c.getAttribute("aria-label"))).toEqual([
      "Mariana Alves, parado há 1 dia",
    ]);
    fireEvent.change(screen.getByLabelText("Responsável"), { target: { value: "todos" } });
    fireEvent.change(screen.getByLabelText("Conexão"), { target: { value: "cs-1" } });
    expect(screen.getAllByTestId("radar-item")).toHaveLength(1);
    expect(screen.getByTestId("radar-contagem-texto").textContent).toBe(
      "1 conversa, da mais antiga para a mais recente",
    );
  });

  it("Passar para… transfere a conversa pela rota de transferência", async () => {
    await abrir();
    fireEvent.change(screen.getByLabelText("Passar para… Rafael Souza"), { target: { value: "u-1" } });
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith("/api/v1/conversations/conv-1/transfer", { to_user_id: "u-1" }),
    );
  });

  it("filtro sem resultado mostra o vazio do protótipo e Mostrar tudo limpa", async () => {
    await abrir();
    fireEvent.change(screen.getByLabelText("Responsável"), { target: { value: "u-1" } });
    expect(screen.getByText("Ninguém esfriando. Bom trabalho!")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mostrar tudo" }));
    expect(screen.getAllByTestId("radar-item")).toHaveLength(2);
  });

  it("assistente na conversa não cai em Sem responsável", async () => {
    const original = RADAR.items;
    RADAR.items = [LEAD_VELHO, { ...LEAD_NOVO, assignee_kind: "ai" }] as never;
    try {
      await abrir();
      const novo = screen.getAllByTestId("radar-item")[1] as HTMLElement;
      expect(within(novo).getByTestId("radar-assignee").textContent).toContain("Assistente na conversa");
      fireEvent.change(screen.getByLabelText("Responsável"), { target: { value: "sem" } });
      expect(screen.queryAllByTestId("radar-item")).toHaveLength(0);
    } finally {
      RADAR.items = original;
    }
  });

  it("conversa fora do escopo (404) só esconde conexão e última mensagem", async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url.startsWith("/api/v1/leads/at-risk")) return { data: RADAR };
      if (url === "/api/v1/team/assignable") return { data: MEMBROS };
      throw new ApiError(404, "not_found", undefined, "req-1");
    });
    montar(<RadarRedesenhado />, true);
    const [velho] = await screen.findAllByTestId("radar-item");
    await waitFor(() =>
      expect(vi.mocked(apiClient.get).mock.calls.map((c) => c[0])).toContain("/api/v1/conversations/conv-1"),
    );
    const v = within(velho as HTMLElement);
    expect(v.queryByText("WhatsApp Suporte")).toBeNull();
    expect(v.queryByText("Pode me mandar o boleto de novo?")).toBeNull();
    expect(v.getByText("Parado há 6 dias")).toBeTruthy();
    expect(v.getByRole("link", { name: "Responder" }).getAttribute("href")).toBe("/app/inbox?id=conv-1");
    // Sem conversa legível, o responsável vem do dono do negócio.
    expect(v.getByTestId("radar-assignee").textContent).toContain("Diego Matos");
  });

  it("conexão escolhida que some das opções volta a valer Todas", async () => {
    await abrir();
    fireEvent.change(screen.getByLabelText("Conexão"), { target: { value: "cs-1" } });
    expect(screen.getAllByTestId("radar-item")).toHaveLength(1);
    // Novo corte em que a conversa da conexão não vem: a opção some.
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url.startsWith("/api/v1/leads/at-risk")) return { data: { ...RADAR, items: [LEAD_NOVO] } };
      if (url === "/api/v1/team/assignable") return { data: MEMBROS };
      throw new Error(`requisição inesperada: ${url}`);
    });
    fireEvent.change(screen.getByLabelText("Parado há mais de"), { target: { value: "7" } });
    await waitFor(() =>
      expect((screen.getByLabelText("Conexão") as HTMLSelectElement).value).toBe("todos"),
    );
    expect(screen.getAllByTestId("radar-item")).toHaveLength(1);
    expect(screen.getAllByTestId("radar-item")[0]?.getAttribute("aria-label")).toBe("Mariana Alves, parado há 1 dia");
  });

  it("celular: o corte de dias em pílulas com aria-pressed", async () => {
    await abrir();
    const pilulas = within(screen.getByTestId("radar-dias-celular")).getAllByRole("button");
    expect(pilulas.map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([
      ["1 dia", "true"],
      ["3 dias", "false"],
      ["7 dias", "false"],
    ]);
    fireEvent.click(pilulas[2] as HTMLElement);
    await waitFor(() =>
      expect(vi.mocked(apiClient.get).mock.calls.map((c) => c[0])).toContain("/api/v1/leads/at-risk?min_hours=168"),
    );
  });
});

describe("regras puras do Radar redesenhado", () => {
  it("quem falou por último", () => {
    expect(quemFalouPorUltimo(CONVERSA as never)).toBe("cliente");
    expect(quemFalouPorUltimo({ ...CONVERSA, last_outbound_at: "2026-11-21T00:00:00Z" } as never)).toBe("equipe");
    expect(quemFalouPorUltimo({ ...CONVERSA, last_inbound_at: null } as never)).toBe("equipe");
  });

  it("responsável: atendente da conversa, dono humano, agente, assistente, ninguém", () => {
    expect(responsavelDoCartao(LEAD_VELHO as never, CONVERSA as never, MEMBROS)).toEqual({
      userId: "u-2",
      nome: "Diego Matos",
      tipo: "humano",
    });
    expect(responsavelDoCartao(LEAD_VELHO as never, undefined, MEMBROS)).toEqual({
      userId: "u-2",
      nome: "Diego Matos",
      tipo: "humano",
    });
    expect(
      responsavelDoCartao({ ...LEAD_NOVO, owner_kind: "ai", owner_agent_name: "Bia" } as never, undefined, MEMBROS),
    ).toEqual({ userId: null, nome: "Bia", tipo: "agente" });
    // A IA atende a conversa sem ser dona do negócio: não é "sem responsável".
    expect(responsavelDoCartao({ ...LEAD_NOVO, assignee_kind: "ai" } as never, undefined, MEMBROS)).toEqual({
      userId: null,
      nome: null,
      tipo: "assistente",
    });
    expect(responsavelDoCartao(LEAD_NOVO as never, undefined, MEMBROS)).toEqual({
      userId: null,
      nome: null,
      tipo: "ninguem",
    });
  });

  it("total por moeda ignora negócio sem valor", () => {
    expect(
      totalPorMoeda([LEAD_VELHO, LEAD_NOVO, { ...LEAD_NOVO, value_cents: null }, { ...LEAD_NOVO, currency: "USD" }] as never),
    ).toEqual([
      { moeda: "BRL", centavos: 340000 },
      { moeda: "USD", centavos: 100000 },
    ]);
  });
});
