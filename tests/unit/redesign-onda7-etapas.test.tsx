/**
 * ONDA 7 DO REDESIGN — Configurações › Etapas do funil no v49.
 *
 * Retratos da chave DESLIGADA, escritos ANTES da onda 7 contra o código de
 * sempre (BASE `design/onda7-etapas`). Com a chave desligada, o HTML tem de
 * ser o mesmo, byte a byte. Com ela ligada, a tela tem as peças do protótipo
 * (`EtapasDoFunil.dc.html`) e nada do que a tela fazia se perde.
 *
 * Só a fronteira é dublada: a API (`apiClient`), a server action, o toast e o
 * roteador. As seções de etapas e de mapeamento rodam de verdade.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/app/settings/tenant/pipelines",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock("@/app/actions/settings/updatePipelineConfig", () => ({
  updatePipelineConfig: vi.fn(async () => ({ ok: true })),
}));

// Polyfills que o Radix Select exige e o jsdom não tem.
window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.setPointerCapture = vi.fn();
window.HTMLElement.prototype.releasePointerCapture = vi.fn();
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

import { apiClient } from "@/lib/api/client";
import { PipelinesClient, type EtapaDoFunil as EtapaDaPagina, type PipelineRow } from "@/app/app/settings/tenant/pipelines/_client";
import { vizinhoAoMover } from "@/app/app/settings/tenant/pipelines/_stages";
import { depoisDeAoArrastar } from "@/lib/leads/paleta-da-etapa";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const VENDAS = "11111111-1111-4111-8111-111111111111";
const TURMAS = "22222222-2222-4222-8222-222222222222";

const FUNIS: PipelineRow[] = [
  {
    id: VENDAS,
    name: "Vendas",
    slug: "vendas",
    vocabulary: { lead: "Contato", deal: "Negócio", won: "Ganho", lost: "Perdido" },
    settings: {},
    is_default: true,
  },
  {
    id: TURMAS,
    name: "Turmas",
    slug: "turmas",
    vocabulary: { lead: "Aluno", deal: "Matrícula", won: "Matriculado", lost: "Desistiu" },
    settings: {},
    is_default: false,
  },
];

const ETAPAS_API: Record<string, Array<Record<string, unknown>>> = {
  [VENDAS]: [
    { id: "v1", name: "Novo contato", is_won: false, is_lost: false, color: "#0139b0", win_probability: null, avisar_na_central: false, expected_duration_hours: null, fluxos: [] },
    { id: "v2", name: "Em conversa", is_won: false, is_lost: false, color: "#2f7d6d", win_probability: 30, avisar_na_central: true, expected_duration_hours: 48, fluxos: [] },
    { id: "v3", name: "Fechado", is_won: true, is_lost: false, color: null, win_probability: null, avisar_na_central: false, expected_duration_hours: null, fluxos: [] },
    { id: "v4", name: "Perdido", is_won: false, is_lost: true, color: "#a94a3c", win_probability: null, avisar_na_central: false, expected_duration_hours: null, fluxos: [] },
  ],
  [TURMAS]: [
    { id: "t1", name: "Interessado", is_won: false, is_lost: false, color: null, win_probability: null, avisar_na_central: false, expected_duration_hours: null, fluxos: [] },
    { id: "t2", name: "Matriculado", is_won: true, is_lost: false, color: null, win_probability: null, avisar_na_central: false, expected_duration_hours: null, fluxos: [] },
    { id: "t3", name: "Desistiu", is_won: false, is_lost: true, color: null, win_probability: null, avisar_na_central: false, expected_duration_hours: null, fluxos: [] },
  ],
};

const MAPA_VAZIO = { new: null, contacted: null, qualifying: null, qualified: null, negotiating: null, won: null, lost: null };

function etapasDaPagina(): Record<string, EtapaDaPagina[]> {
  return Object.fromEntries(
    Object.entries(ETAPAS_API).map(([id, lista]) => [
      id,
      lista.map((e) => ({ id: e.id as string, name: e.name as string, is_archived: false, is_won: e.is_won as boolean, is_lost: e.is_lost as boolean })),
    ]),
  );
}

function montar({ ligado, admin = true }: { ligado: boolean; admin?: boolean }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const arvore = (filhos: ReactNode) =>
    ligado ? <ProvedorDoRedesign ligado>{filhos}</ProvedorDoRedesign> : <>{filhos}</>;
  return render(
    <QueryClientProvider client={qc}>
      {arvore(
        <PipelinesClient
          pipelines={FUNIS}
          etapas={etapasDaPagina()}
          podeEditarConfig={admin}
          podeDuplicar={admin}
          comandaDisponivel={false}
        />,
      )}
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.location.hash = "";
  vi.mocked(apiClient.get).mockImplementation(async (rota: string) => {
    // Dados de USO (taxa histórica e tempo na etapa): nenhum dos dois modos os
    // mostra; o mock fica para provar que, mesmo com a rota respondendo, nada aparece.
    if (String(rota).includes("/win-rates")) {
      return {
        data: {
          inicio: "2025-11-26T00:00:00.000Z",
          fim: "2026-11-26T00:00:00.000Z",
          dias: 365,
          truncado: false,
          taxas: [
            { etapa_id: "v1", total: 20, ganhos: 8, percentual: 40, sugestao: 40 },
            { etapa_id: "v2", total: 7, ganhos: 3, percentual: 43, sugestao: null },
          ],
          tempo_na_etapa: {
            truncado: false,
            etapas: [{ etapa_id: "v1", quantidade: 14, horas_mediana: 30 }],
          },
        },
      };
    }
    const id = Object.keys(ETAPAS_API).find((k) => String(rota).includes(k)) ?? VENDAS;
    return { data: { etapas: ETAPAS_API[id], mapeamento: { ...MAPA_VAZIO, won: id === VENDAS ? "v3" : null } } };
  });
  vi.mocked(apiClient.patch).mockResolvedValue({ data: { etapas: [] } });
});
afterEach(cleanup);

/** Abre os dois funis do acordeão (desligada) e espera as etapas carregarem. */
async function abrirTudoDesligado() {
  fireEvent.click(screen.getByTestId("alternar-todos-os-funis"));
  await waitFor(() => expect(screen.getByTestId(`etapas-${VENDAS}`)).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId(`etapas-${TURMAS}`)).toBeTruthy());
  await waitFor(() => expect(screen.queryAllByTestId("etapas-carregando")).toHaveLength(0));
}

describe("onda 7 — Etapas do funil, retrato da chave DESLIGADA", () => {
  it("a tela de sempre também não mostra dado de uso (decisão da 2.8.0)", async () => {
    const { container } = montar({ ligado: false });
    await abrirTudoDesligado();
    expect(container.querySelector('[data-testid^="taxa-"], [data-testid^="usar-taxa-"], [data-testid^="tempo-etapa-"]')).toBeNull();
    expect(container.textContent ?? "").not.toMatch(/nesta etapa agora|Usar \d+%/);
  });

  it("admin, dois funis abertos e o editor do primeiro aberto", async () => {
    const { container } = montar({ ligado: false });
    await abrirTudoDesligado();
    fireEvent.click(screen.getByTestId(`abrir-editor-${VENDAS}`));
    expect(container.innerHTML).toMatchSnapshot();
  });

  it("gerente (sem vocabulário), dois funis abertos", async () => {
    const { container } = montar({ ligado: false, admin: false });
    await abrirTudoDesligado();
    expect(container.innerHTML).toMatchSnapshot();
  });
});

describe("onda 7 — a chave desligada não ganha marca do redesign", () => {
  it("nenhum data-rd-etapas e nenhuma coluna «Seus funis»", async () => {
    const { container } = montar({ ligado: false });
    await abrirTudoDesligado();
    expect(container.querySelector("[data-rd-etapas]")).toBeNull();
    expect(container.querySelector("[data-rd-cor]")).toBeNull();
    expect(screen.queryByText("Seus funis")).toBeNull();
  });
});

/** Espera o funil escolhido carregar as etapas (redesign). */
async function esperarEtapas(id: string) {
  await waitFor(() => expect(screen.getByTestId(`etapas-${id}`)).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId(`nome-${ETAPAS_API[id]![0]!.id as string}`)).toBeTruthy());
}

describe("onda 7 — Etapas do funil com a chave LIGADA (protótipo v49)", () => {
  it("coluna «Seus funis»: nome, selo Entrada, N etapas e a frase do funil de entrada — nunca negócios", async () => {
    const { container } = montar({ ligado: true });
    await esperarEtapas(VENDAS);
    const coluna = screen.getByRole("complementary", { name: "Funis" });
    expect(within(coluna).getByText("Seus funis")).toBeTruthy();
    const vendas = screen.getByTestId(`escolher-funil-${VENDAS}`);
    const turmas = screen.getByTestId(`escolher-funil-${TURMAS}`);
    expect(vendas.getAttribute("aria-current")).toBe("true");
    expect(turmas.getAttribute("aria-current")).toBeNull();
    expect(within(vendas).getByText("Entrada")).toBeTruthy();
    expect(within(vendas).getByText("4 etapas")).toBeTruthy();
    expect(within(vendas).getByText("Funil de entrada — conversas novas viram negócio aqui")).toBeTruthy();
    expect(within(turmas).queryByText("Entrada")).toBeNull();
    // Regra do Filipe: a tela nova não mostra dado de uso em lugar nenhum.
    expect(container.textContent ?? "").not.toMatch(/\d+\s+negócios?/);
  });

  it("nenhum dado de uso: sem taxa, sem «nesta etapa agora», sem «Usar N%?»", async () => {
    const { container } = montar({ ligado: true });
    await esperarEtapas(VENDAS);
    fireEvent.click(screen.getByTestId(`abrir-editor-${VENDAS}`));
    const texto = container.textContent ?? "";
    expect(texto).not.toMatch(/nesta etapa agora|passaram por esta etapa|passou por esta etapa|Usar \d+%/);
    expect(container.querySelector('[data-testid^="taxa-"], [data-testid^="usar-taxa-"], [data-testid^="tempo-etapa-"]')).toBeNull();
  });

  it("à direita: título do funil + N etapas, cartão Etapas com ajuda e «Adicionar etapa»", async () => {
    montar({ ligado: true });
    await esperarEtapas(VENDAS);
    const corpo = screen.getByTestId(`funil-${VENDAS}`);
    expect(within(corpo).getByRole("heading", { level: 2, name: "Vendas" })).toBeTruthy();
    const cartao = screen.getByTestId(`etapas-${VENDAS}`);
    expect(cartao.getAttribute("data-rd-etapas")).toBe("cartao");
    expect(within(cartao).getByRole("heading", { name: "Etapas" })).toBeTruthy();
    expect(
      within(cartao).getByText(
        "São as colunas do funil, da esquerda para a direita. Arraste pela alça ou use as setas para mudar a ordem.",
      ),
    ).toBeTruthy();
    expect(within(cartao).getByRole("button", { name: /Adicionar etapa/ })).toBeTruthy();
    // O cabeçalho de colunas da tela antiga não existe no protótipo.
    expect(within(cartao).queryByTestId("etapas-cabecalho")).toBeNull();
  });

  it("cada linha: alça, setas, nome, seis cores, tipo e arquivar — sem chance nem contagem na linha", async () => {
    montar({ ligado: true });
    await esperarEtapas(VENDAS);
    const linha = screen.getByTestId("etapa-v1").querySelector('[data-rd-etapas="linha"]') as HTMLElement;
    expect(linha).toBeTruthy();
    expect(within(linha).getByTestId("alca-v1").getAttribute("draggable")).toBe("true");
    expect(within(linha).getByTestId("subir-v1").hasAttribute("disabled")).toBe(true);
    expect(within(linha).getByTestId("descer-v1").hasAttribute("disabled")).toBe(false);
    expect((within(linha).getByTestId("nome-v1") as HTMLInputElement).value).toBe("Novo contato");
    const cores = within(linha).getByRole("group", { name: "Cor da etapa «Novo contato»" });
    const bolinhas = within(cores).getAllByRole("button");
    // Seis da paleta (botões); a sétima, a personalizada, é um seletor de cor.
    expect(bolinhas).toHaveLength(6);
    expect(within(cores).getByTestId("cor-v1-personalizada").getAttribute("aria-pressed")).toBe("false");
    expect(
      bolinhas.filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.getAttribute("title")),
    ).toEqual(["Azul"]);
    expect(within(linha).getByTestId("papel-v1").textContent).toBe("Em andamento");
    expect(within(screen.getByTestId("etapa-v3")).getByTestId("papel-v3").textContent).toBe("Ganho");
    expect(within(screen.getByTestId("etapa-v4")).getByTestId("papel-v4").textContent).toBe("Perdido");
    const arquivar = within(linha).getByTestId("arquivar-v1");
    expect(arquivar.getAttribute("aria-label")).toBe("Arquivar «Novo contato»");
    expect(within(linha).queryByTestId("probabilidade-v1")).toBeNull();
    // Etapa sem cor gravada não marca bolinha nenhuma.
    const semCor = within(screen.getByTestId("etapa-v3")).getByRole("group", { name: "Cor da etapa «Fechado»" });
    expect(within(semCor).getAllByRole("button").some((b) => b.getAttribute("aria-pressed") === "true")).toBe(false);
  });

  it("escolher uma cor grava a cor da etapa pelo PATCH de sempre", async () => {
    montar({ ligado: true });
    await esperarEtapas(VENDAS);
    fireEvent.click(screen.getByTestId("cor-v1-9a5b2e"));
    await waitFor(() => expect(vi.mocked(apiClient.patch)).toHaveBeenCalled());
    const [rota, corpo] = vi.mocked(apiClient.patch).mock.calls[0]!;
    expect(String(rota)).toContain(`/pipelines/${VENDAS}/stages/v1`);
    expect(corpo).toEqual({ color: "#9a5b2e" });
  });

  it("cor personalizada: escolher #123abc grava UM PATCH só, no fim", async () => {
    montar({ ligado: true });
    await esperarEtapas(VENDAS);
    const entrada = screen.getByTestId("cor-v1-personalizada") as HTMLInputElement;
    // Arrastar no seletor dispara `input` várias vezes: nada é gravado.
    fireEvent.input(entrada, { target: { value: "#111111" } });
    fireEvent.input(entrada, { target: { value: "#222222" } });
    expect(vi.mocked(apiClient.patch)).not.toHaveBeenCalled();
    fireEvent.change(entrada, { target: { value: "#123ABC" } });
    await waitFor(() => expect(vi.mocked(apiClient.patch)).toHaveBeenCalled());
    expect(vi.mocked(apiClient.patch)).toHaveBeenCalledTimes(1);
    const [rota, corpo] = vi.mocked(apiClient.patch).mock.calls[0]!;
    expect(String(rota)).toContain(`/pipelines/${VENDAS}/stages/v1`);
    expect(corpo).toEqual({ color: "#123abc" });
  });

  it("cor personalizada: cor fora da paleta marca só a personalizada; cor da paleta não a marca", async () => {
    const original = ETAPAS_API[VENDAS]![1]!.color;
    ETAPAS_API[VENDAS]![1]!.color = "#123abc";
    onTestFinished(() => {
      ETAPAS_API[VENDAS]![1]!.color = original;
    });
    montar({ ligado: true });
    await esperarEtapas(VENDAS);
    const fora = within(screen.getByTestId("etapa-v2")).getByRole("group", { name: "Cor da etapa «Em conversa»" });
    expect(within(fora).getAllByRole("button").some((b) => b.getAttribute("aria-pressed") === "true")).toBe(false);
    const propria = within(fora).getByTestId("cor-v2-personalizada") as HTMLInputElement;
    expect(propria.getAttribute("aria-pressed")).toBe("true");
    expect(propria.value).toBe("#123abc");
    const daPaleta = within(screen.getByTestId("etapa-v1")).getByTestId("cor-v1-personalizada");
    expect(daPaleta.getAttribute("aria-pressed")).toBe("false");
  });

  it("v74: as seis bolinhas e a 7ª levam a marca do redesign; a 7ª diz se está vazia ou cheia", async () => {
    const original = ETAPAS_API[VENDAS]![1]!.color;
    ETAPAS_API[VENDAS]![1]!.color = "#123abc";
    onTestFinished(() => {
      ETAPAS_API[VENDAS]![1]!.color = original;
    });
    montar({ ligado: true });
    await esperarEtapas(VENDAS);
    const cores = within(screen.getByTestId("etapa-v1")).getByRole("group", { name: "Cor da etapa «Novo contato»" });
    expect(cores.querySelectorAll('[data-rd-cor="bolinha"]')).toHaveLength(6);
    expect(within(screen.getByTestId("etapa-v1")).getByTestId("cor-v1-personalizada").closest("label")).toHaveAttribute(
      "data-rd-cor",
      "personalizada",
    );
    expect(within(screen.getByTestId("etapa-v2")).getByTestId("cor-v2-personalizada").closest("label")).toHaveAttribute(
      "data-rd-cor",
      "personalizada-cheia",
    );
  });

  it("arrastar pela alça manda o mesmo depois_de das setas", async () => {
    montar({ ligado: true });
    await esperarEtapas(VENDAS);
    fireEvent.dragStart(screen.getByTestId("alca-v1"));
    fireEvent.dragOver(screen.getByTestId("etapa-v3"));
    fireEvent.drop(screen.getByTestId("etapa-v3"));
    await waitFor(() => expect(vi.mocked(apiClient.patch)).toHaveBeenCalled());
    const [rota, corpo] = vi.mocked(apiClient.patch).mock.calls[0]!;
    expect(String(rota)).toContain("/stages/v1");
    expect(corpo).toEqual({ depois_de: "v3" });
  });

  it("chance, janela, follow-up e aviso à equipe ficam em «Mais opções das etapas»", async () => {
    montar({ ligado: true });
    await esperarEtapas(VENDAS);
    const mais = screen.getByTestId(`mais-opcoes-das-etapas-${VENDAS}`);
    expect(mais.tagName).toBe("DETAILS");
    expect((mais as HTMLDetailsElement).open).toBe(false);
    const v2 = within(mais).getByTestId("mais-opcoes-v2");
    expect((within(v2).getByTestId("probabilidade-v2") as HTMLInputElement).value).toBe("30");
    expect((within(v2).getByTestId("janela-dias-v2") as HTMLInputElement).value).toBe("2");
    expect(within(v2).getByTestId("avisar-v2").getAttribute("aria-checked")).toBe("true");
    expect(within(v2).getByTestId("fluxos-de-v2")).toBeTruthy();
    // O passo do assistente e o link para o mapeamento continuam alcançáveis.
    expect(within(within(mais).getByTestId("mais-opcoes-v3")).getByTestId("passo-de-v3")).toBeTruthy();
  });

  it("cartão Vocabulário: Negócio, Ganho, Perdido e a prévia «Seu funil vai mostrar»", async () => {
    montar({ ligado: true });
    await esperarEtapas(VENDAS);
    const vocab = screen.getByTestId(`vocabulario-${VENDAS}`);
    expect(within(vocab).getByRole("heading", { name: "Vocabulário" })).toBeTruthy();
    const negocio = within(vocab).getByLabelText("Negócio") as HTMLInputElement;
    expect(negocio.value).toBe("Negócio");
    expect((within(vocab).getByLabelText("Ganho") as HTMLInputElement).value).toBe("Ganho");
    expect((within(vocab).getByLabelText("Perdido") as HTMLInputElement).value).toBe("Perdido");
    const previa = screen.getByTestId(`previa-do-vocabulario-${VENDAS}`);
    expect(previa.textContent).toBe("Seu funil vai mostrar:Novo NegócioMarcar como GanhoMarcar como Perdido");
    fireEvent.change(negocio, { target: { value: "Pedido" } });
    expect(previa.textContent).toContain("Novo Pedido");
    expect(within(vocab).getByRole("button", { name: "Salvar vocabulário e campos" })).toBeTruthy();
  });

  it("«Mais opções do funil» monta só ao abrir e traz o resto do editor (Contato, motivos, campos)", async () => {
    montar({ ligado: true });
    await esperarEtapas(VENDAS);
    expect(screen.queryByTestId("motivos-de-perda-sao-da-empresa")).toBeNull();
    const abrir = screen.getByTestId(`abrir-editor-${VENDAS}`);
    expect(abrir.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(abrir);
    expect(abrir.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("motivos-de-perda-sao-da-empresa")).toBeTruthy();
    expect(screen.getByText("Motivos de ganho (separados por vírgula)")).toBeTruthy();
    expect((screen.getByLabelText("Contato") as HTMLInputElement).value).toBe("Contato");
  });

  it("escolher outro funil mostra o dele e esconde (sem desmontar) o anterior", async () => {
    montar({ ligado: true });
    await esperarEtapas(VENDAS);
    // O corpo de um funil só monta na primeira escolha (#3176).
    expect(screen.queryByTestId(`etapas-${TURMAS}`)).toBeNull();
    fireEvent.click(screen.getByTestId(`escolher-funil-${TURMAS}`));
    await esperarEtapas(TURMAS);
    expect(screen.getByTestId(`funil-${TURMAS}`).hidden).toBe(false);
    expect(screen.getByTestId(`funil-${VENDAS}`).hidden).toBe(true);
    expect(screen.getByTestId(`escolher-funil-${TURMAS}`).getAttribute("aria-current")).toBe("true");
  });

  it("o hash de uma âncora de outro funil escolhe esse funil", async () => {
    window.location.hash = `#mapeamento-${TURMAS}`;
    montar({ ligado: true });
    await esperarEtapas(TURMAS);
    expect(screen.getByTestId(`escolher-funil-${TURMAS}`).getAttribute("aria-current")).toBe("true");
    expect(screen.getByTestId(`funil-${TURMAS}`).hidden).toBe(false);
  });

  it("gerente: etapas e mapeamento à mostra, sem Vocabulário nem «Mais opções do funil»", async () => {
    montar({ ligado: true, admin: false });
    await esperarEtapas(VENDAS);
    expect(screen.queryByTestId(`vocabulario-${VENDAS}`)).toBeNull();
    expect(screen.queryByTestId(`abrir-editor-${VENDAS}`)).toBeNull();
    expect(screen.queryByTestId("duplicar-funil")).toBeNull();
    await waitFor(() => expect(screen.getByTestId(`mapeamento-${VENDAS}`)).toBeTruthy());
  });

  it("quem pode duplicar acha o botão onde o protótipo tem «Novo funil»", async () => {
    montar({ ligado: true });
    await esperarEtapas(VENDAS);
    const coluna = screen.getByRole("complementary", { name: "Funis" });
    expect(within(coluna).getByTestId("duplicar-funil").textContent).toContain("Duplicar funil");
  });
});

describe("depoisDeAoArrastar — a alça manda o mesmo pedido das setas", () => {
  const E = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  const comoEtapas = E.map((e) => ({ ...e, name: e.id, is_won: false, is_lost: false }));
  it("descer uma casa ≡ seta para frente", () => {
    expect(depoisDeAoArrastar(E, "b", "c")).toBe(vizinhoAoMover(comoEtapas, 1, "descer"));
  });
  it("subir uma casa ≡ seta para trás", () => {
    expect(depoisDeAoArrastar(E, "c", "b")).toBe(vizinhoAoMover(comoEtapas, 2, "subir"));
  });
  it("soltar sobre a primeira coluna vai para o começo", () => {
    expect(depoisDeAoArrastar(E, "d", "a")).toBeNull();
  });
  it("soltar sobre a última coluna vai para o fim", () => {
    expect(depoisDeAoArrastar(E, "a", "d")).toBe("d");
  });
  it("soltar sobre si mesma ou id desconhecido não pede nada", () => {
    expect(depoisDeAoArrastar(E, "b", "b")).toBeUndefined();
    expect(depoisDeAoArrastar(E, "x", "b")).toBeUndefined();
  });
});
