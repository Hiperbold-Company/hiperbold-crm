/**
 * A coluna do quadro desenha 100 cartões por vez, com "Mostrar mais".
 *
 * `KanbanBoard` e `StageColumn` são os REAIS, com o funil inteiro no cache como a
 * página faz. Dublês: o dnd (o `DropResult` entra pelo `onDragEnd`, sem pixels) e
 * o cartão, que só precisa dizer que foi desenhado.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BoardData } from "@/lib/kanban/types";
import type { Lead } from "@/lib/types/leads";

const h = vi.hoisted(() => ({
  post: vi.fn(),
  onDragEnd: null as ((r: unknown) => void) | null,
  moverPara: new Map<string, (stageId: string) => void>(),
}));

vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ onDragEnd, children }: { onDragEnd: (r: unknown) => void; children: ReactNode }) => {
    h.onDragEnd = onDragEnd;
    return <div>{children}</div>;
  },
  Droppable: ({ children }: { children: (p: object, s: object) => ReactNode }) => (
    <>{children({ innerRef: () => {}, droppableProps: {}, placeholder: null }, { isDraggingOver: false })}</>
  ),
}));
vi.mock("./KanbanCard", () => ({
  KanbanCard: ({ lead, onMoverPara }: { lead: Lead; onMoverPara?: (l: Lead, s: string) => void }) => {
    h.moverPara.set(lead.id, (s) => onMoverPara?.(lead, s));
    return <div data-testid="cartao" data-id={lead.id} data-rfd-drag-handle-draggable-id={lead.id} tabIndex={0} />;
  },
}));
vi.mock("./LeadDossier", () => ({
  LeadDossier: ({ lead }: { lead: Lead }) => <div data-testid="ficha">{lead.id}</div>,
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));
vi.mock("@/hooks/leads/useAtRiskLeads", () => ({ useAtRiskLeads: () => ({ data: null }) }));
vi.mock("@/hooks/leads/useReactivations", () => ({ useReactivations: () => ({ data: [] }) }));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: () => ({ status: "SUBSCRIBED", ultimaEntrega: null }),
}));
vi.mock("@/hooks/realtime/useRefetchDeSeguranca", () => ({ useRefetchDeSeguranca: () => undefined }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { post: h.post, patch: vi.fn(), get: vi.fn(() => new Promise<never>(() => {})) },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

import { chaveDoQuadro } from "@/hooks/kanban/useBoard";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import { applyFilters, type LeadFilters } from "@/lib/kanban/filters";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import type { Idioma } from "@/lib/i18n/idiomas";
import { KanbanBoard } from "./KanbanBoard";

const FUNIL = "p-1";
const COMPRIDA = "s-comprida";
const CURTA = "s-curta";

const etapas = [
  { id: COMPRIDA, name: "Novo", position: 0 },
  { id: CURTA, name: "Contato", position: 1 },
] as unknown as BoardData["stages"];

function negocio(etapa: string, i: number, over: Partial<Lead> = {}): Lead {
  return {
    id: `${etapa}-${i}`,
    title: `Negócio ${i}`,
    stage_id: etapa,
    position_in_stage: i * 1000,
    updated_at: "2026-12-21T12:00:00.000Z",
    value_cents: 100,
    currency: "BRL",
    tags: [],
    ...over,
  } as unknown as Lead;
}

const lista = (etapa: string, n: number) => Array.from({ length: n }, (_, i) => negocio(etapa, i + 1));

let qc: QueryClient;

/** A página em miniatura: funil inteiro no cache, `leads` filtrado por fora. */
function Pagina({ filtros = {}, lead }: { filtros?: Partial<LeadFilters>; lead?: string }) {
  const quadro = qc.getQueryData<BoardData>(chaveDoQuadro(FUNIL))!;
  return (
    <KanbanBoard
      pipelineId={FUNIL}
      pipeline={quadro.pipeline}
      stages={quadro.stages}
      leads={applyFilters(quadro.leads, filtros as LeadFilters)}
      leadInicial={lead ?? null}
      recorte={JSON.stringify(filtros)}
    />
  );
}

function montar(leads: Lead[], props: Parameters<typeof Pagina>[0] = {}, idioma: Idioma = "pt-BR", v2 = false) {
  const gravar = (ls: Lead[]) =>
    qc.setQueryData<BoardData>(chaveDoQuadro(FUNIL), {
      pipeline: { id: FUNIL, settings: null } as unknown as BoardData["pipeline"],
      stages: etapas,
      leads: ls,
    });
  gravar(leads);
  const arvore = (p: Parameters<typeof Pagina>[0]) => (
    <QueryClientProvider client={qc}>
      <IdiomaProvider locale={idioma}>
        <ProvedorDoRedesign ligado={v2}>
          <Pagina {...p} />
        </ProvedorDoRedesign>
      </IdiomaProvider>
    </QueryClientProvider>
  );
  const r = render(arvore(props));
  return {
    ...r,
    redesenhar: (p: Parameters<typeof Pagina>[0] = props) => r.rerender(arvore(p)),
    gravar,
  };
}

const coluna = (id: string) => document.querySelector<HTMLElement>(`[data-etapa-do-quadro="${id}"]`)!;
const desenhados = (id = COMPRIDA) =>
  [...coluna(id).querySelectorAll<HTMLElement>("[data-testid=cartao]")].map((e) => e.dataset.id!);
const botao = () => screen.queryByTestId("mostrar-mais-da-coluna");
const cabecalho = (id = COMPRIDA) => coluna(id).querySelector("[data-cabecalho-da-etapa]")!.textContent!;

async function soltar(id: string, de: string, para: string, index: number) {
  await act(async () => {
    h.onDragEnd?.({
      draggableId: id,
      source: { droppableId: de, index: 0 },
      destination: { droppableId: para, index },
    });
  });
  await waitFor(() => expect(h.post).toHaveBeenCalled());
}

beforeEach(() => {
  h.post.mockReset();
  // O servidor confirma o que a tela pediu.
  h.post.mockImplementation(async (url: string, corpo: Record<string, unknown>) => ({
    data: {
      id: url.split("/")[4],
      stage_id: corpo.stage_id,
      position_in_stage: corpo.position_in_stage,
      updated_at: "2026-12-21T12:00:01.000Z",
    },
  }));
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

describe("coluna comprida desenha por partes", () => {
  it.each([false, true])("100 cartões, contagem e valor de todos (tema v2: %s)", (v2) => {
    montar(lista(COMPRIDA, 1180), {}, "pt-BR", v2);
    expect(desenhados()).toHaveLength(100);
    expect(cabecalho()).toContain("1180");
    expect(cabecalho().replace(/\s/g, " ")).toContain("R$ 1.180");
    expect(botao()!.textContent).toBe("Mostrar mais (1.080)");
  });

  it.each([
    ["en", "Show more (1,080)"],
    ["es", "Mostrar más (1080)"],
  ] as const)("em %s o botão diz %s", (idioma, texto) => {
    montar(lista(COMPRIDA, 1180), {}, idioma);
    expect(botao()!.textContent).toBe(texto);
  });

  it("cada clique mostra mais 100, e o botão some no fim", async () => {
    const user = userEvent.setup();
    montar(lista(COMPRIDA, 250));
    await user.click(botao()!);
    expect(desenhados()).toHaveLength(200);
    expect(botao()!.textContent).toBe("Mostrar mais (50)");
    await user.click(botao()!);
    expect(desenhados()).toHaveLength(250);
    expect(botao()).toBeNull();
  });

  it("pelo teclado, o foco vai para o primeiro cartão novo", async () => {
    const user = userEvent.setup();
    montar(lista(COMPRIDA, 150));
    act(() => botao()!.focus());
    await user.keyboard("{Enter}");
    expect(document.activeElement?.getAttribute("data-id")).toBe(`${COMPRIDA}-101`);
  });

  it("com exatamente 100 negócios não há corte nem botão", () => {
    montar(lista(COMPRIDA, 100));
    expect(desenhados()).toHaveLength(100);
    expect(botao()).toBeNull();
  });

  it("selecionar todos pega a coluna inteira, e o cabeçalho diz quantos", () => {
    montar(lista(COMPRIDA, 250));
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar todos em Novo" }));
    expect(cabecalho()).toContain("250/250");
  });
});

describe("filtro e busca", () => {
  it("acham o negócio que estava atrás do botão", () => {
    const { redesenhar } = montar(lista(COMPRIDA, 250));
    expect(desenhados()).not.toContain(`${COMPRIDA}-240`);
    redesenhar({ filtros: { search: "Negócio 240" } });
    expect(desenhados()).toEqual([`${COMPRIDA}-240`]);
    expect(botao()).toBeNull();
  });

  it("resultado com mais de 100 mantém o botão, com quantos do RESULTADO faltam", () => {
    const leads = lista(COMPRIDA, 400).map((l, i) => (i % 2 ? { ...l, title: `Alvo ${i}` } : l));
    const { redesenhar } = montar(leads);
    redesenhar({ filtros: { search: "Alvo" } });
    expect(desenhados()).toHaveLength(100);
    expect(cabecalho()).toContain("200");
    expect(botao()!.textContent).toBe("Mostrar mais (100)");
    redesenhar({ filtros: {} });
    expect(desenhados()).toHaveLength(100);
  });
});

describe("mover com cartões não desenhados", () => {
  it("soltar no fim do que está visível grava logo depois do último visível, e o cartão fica na tela", async () => {
    const { redesenhar } = montar([...lista(COMPRIDA, 250), ...lista(CURTA, 1)]);
    await soltar(`${CURTA}-1`, CURTA, COMPRIDA, 100);
    expect(h.post.mock.calls[0]![1]).toMatchObject({ stage_id: COMPRIDA, position_in_stage: 100_500 });
    redesenhar();
    expect(desenhados().at(-1)).toBe(`${CURTA}-1`);
    expect(desenhados()).toHaveLength(101);
    expect(botao()!.textContent).toBe("Mostrar mais (150)");
  });

  it("na mesma coluna, levar o primeiro para o fim do visível também para antes do 101º", async () => {
    const { redesenhar } = montar(lista(COMPRIDA, 250));
    await soltar(`${COMPRIDA}-1`, COMPRIDA, COMPRIDA, 99);
    expect(h.post.mock.calls[0]![1]).toMatchObject({ position_in_stage: 100_500 });
    redesenhar();
    expect(desenhados().at(-1)).toBe(`${COMPRIDA}-1`);
  });

  it("soltar entre dois cartões grava o meio, e ninguém da tela vai para trás do botão", async () => {
    const { redesenhar } = montar([...lista(COMPRIDA, 250), ...lista(CURTA, 1)]);
    await soltar(`${CURTA}-1`, CURTA, COMPRIDA, 50);
    expect(h.post.mock.calls[0]![1]).toMatchObject({ position_in_stage: 50_500 });
    redesenhar();
    expect(desenhados()[50]).toBe(`${CURTA}-1`);
    expect(desenhados()).toContain(`${COMPRIDA}-100`);
  });

  it("\"Mover para…\" entra no topo da coluna comprida e aparece", async () => {
    const { redesenhar } = montar([...lista(COMPRIDA, 250), ...lista(CURTA, 1)]);
    await act(async () => h.moverPara.get(`${CURTA}-1`)!(COMPRIDA));
    await waitFor(() => expect(h.post).toHaveBeenCalled());
    expect(h.post.mock.calls[0]![1]).toMatchObject({ stage_id: COMPRIDA, position_in_stage: 0 });
    redesenhar();
    expect(desenhados()[0]).toBe(`${CURTA}-1`);
    expect(desenhados()).toContain(`${COMPRIDA}-100`);
  });

  it("negócio que chega por outra pessoa não recolhe a coluna aberta nem esconde o último", async () => {
    const user = userEvent.setup();
    const leads = lista(COMPRIDA, 250);
    const { redesenhar, gravar } = montar(leads);
    await user.click(botao()!);
    gravar([negocio(COMPRIDA, 0), ...leads]);
    redesenhar();
    expect(desenhados()).toHaveLength(201);
    expect(desenhados()).toContain(`${COMPRIDA}-200`);
  });
});

it("`?lead=` abre a ficha do negócio fora dos 100, sem desenhar a coluna até ele", () => {
  montar(lista(COMPRIDA, 250), { lead: `${COMPRIDA}-240` });
  expect(screen.getByTestId("ficha").textContent).toBe(`${COMPRIDA}-240`);
  expect(desenhados()).toHaveLength(100);
});
