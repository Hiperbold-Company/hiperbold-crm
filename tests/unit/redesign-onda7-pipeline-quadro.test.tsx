/**
 * ONDA 7 DO REDESIGN — o QUADRO do funil (`/app/pipelines/[id]`) no v49.
 *
 * Desligada: cabeçalho e linha de filtros saem com o HTML de sempre (retrato
 * escrito contra o código ANTES da onda 7).
 * Ligada: as peças do protótipo `Pipeline.dc.html` — "N em aberto · R$" ao
 * lado do "Novo negócio"; busca com lupa, "Todos os responsáveis", "Parados há
 * mais de 7 dias", "Mais filtros"; "Editar cartão" na ponta da linha dos filtros
 * e a densidade recolhida no "⋯" (a função continua alcançável).
 *
 * Só a fronteira é dublada: rede (useBoard, membros, agentes), roteador e o
 * diálogo do Editar cartão. O cabeçalho e a FilterBar rodam de verdade.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import type { Pipeline, Stage } from "@/lib/kanban/types";

const h = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: h.replace, push: vi.fn() }),
  usePathname: () => "/app/pipelines/p-1",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/hooks/kanban/useBoard", () => ({
  useBoard: () => ({
    data: {
      pipeline: { id: "p-1", name: "Vendas", vocabulary: null, settings: {}, is_archived: false },
      stages: [],
      leads: [
        lead("l-1", "open", 120000),
        lead("l-2", "open", 990000),
        lead("l-3", "open", null),
        lead("l-4", "won", 468000),
      ],
    },
    isLoading: false,
    error: null,
    pulses: [],
    realtimeStatus: "SUBSCRIBED",
    seguranca: { divergencias: 0, ultimaVerificacao: null },
  }),
}));
vi.mock("@/components/kanban/NewLeadDialog", () => ({ NewLeadDialog: () => null }));
vi.mock("@/components/kanban/BulkActionBar", () => ({ BulkActionBar: () => null }));
vi.mock("@/components/kanban/ListaDoFunil", () => ({ ListaDoFunil: () => null }));
vi.mock("@/components/kanban/CalendarioDoFunil", () => ({ CalendarioDoFunil: () => null }));
vi.mock("@/components/kanban/KanbanBoard", () => ({ KanbanBoard: () => <div data-testid="quadro" /> }));
vi.mock("@/components/kanban/EditarCartao", () => ({
  BotaoEditarCartao: () => (
    <button type="button" data-testid="editar-cartao">
      Editar cartão
    </button>
  ),
}));
vi.mock("@/hooks/kanban/useEventosManuais", () => ({ useEventosManuais: () => undefined }));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));
vi.mock("@/hooks/kanban/useAssignableAgents", () => ({ useAssignableAgents: () => ({ data: [] }) }));
vi.mock("@/hooks/useAbaixoDeMd", () => ({ useAbaixoDeMd: () => false }));
vi.mock("@/hooks/auth/AuthProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/auth/AuthProvider")>()),
  useActiveOrg: () => ({ orgId: "org-1", role: "admin", timezone: "America/Sao_Paulo" }),
  useUser: () => ({ id: "u-1" }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

function lead(id: string, status: string, value_cents: number | null) {
  return {
    id,
    title: id,
    status,
    value_cents,
    currency: "BRL",
    tags: [],
    created_at: "2026-11-01T12:00:00Z",
    stage_changed_at: "2026-11-01T12:00:00Z",
  };
}

const ETAPAS = [{ id: "e-1", name: "Novo contato", position: 0, is_won: false, is_lost: false }] as unknown as Stage[];
const FUNIS = [
  { id: "p-1", name: "Vendas" },
  { id: "p-2", name: "Pedidos" },
] as unknown as Pipeline[];

async function tela(ligado: boolean) {
  const { PipelinePageClient } = await import("@/app/app/pipelines/[id]/_client");
  return render(
    <ProvedorDoRedesign ligado={ligado}>
      <PipelinePageClient
        pipelineId="p-1"
        initialName="Vendas"
        role="admin"
        funis={FUNIS}
        funilInicial={{ id: "p-1", name: "Vendas", vocabulary: null, settings: {}, is_archived: false } as unknown as Pipeline}
        etapasIniciais={ETAPAS}
      />
    </ProvedorDoRedesign>,
  ).container;
}

afterEach(() => {
  cleanup();
  h.replace.mockReset();
});

describe("onda 7 — quadro do funil, chave DESLIGADA", () => {
  it("cabeçalho e linha de filtros: HTML idêntico ao de antes da onda 7", async () => {
    const c = await tela(false);
    expect(c.querySelector("header")?.outerHTML).toMatchSnapshot("cabecalho");
    const filtros = c.querySelector("header")?.parentElement?.querySelector(":scope > div.flex-wrap.rounded-lg");
    expect(filtros?.outerHTML).toMatchSnapshot("filtros");
  });
});

describe("onda 7 — quadro do funil, chave LIGADA", () => {
  it("cabeçalho: resumo dos negócios abertos ao lado do Novo negócio, sem Compacta nem Editar cartão", async () => {
    const c = await tela(true);
    const header = c.querySelector("header") as HTMLElement;
    const resumo = header.querySelector('[data-rd-pipeline="resumo"]');
    // 3 abertos (o ganho fica de fora); soma só dos que têm valor, em reais.
    expect(resumo?.textContent?.replace(/\s/g, " ")).toMatch(/^3 em aberto · R\$ ?11\.100$/);
    expect(header.textContent).toContain("Novo negócio");
    expect(header.querySelector('[data-testid="densidade-do-quadro"]')).toBeNull();
    expect(header.querySelector('[data-testid="editar-cartao"]')).toBeNull();
  });

  it("filtros: busca com lupa, Todos os responsáveis, Parados, Mais filtros e as ações na ponta", async () => {
    const c = await tela(true);
    const filtros = c.querySelector('[data-rd-pipeline="filtros"]') as HTMLElement;
    const busca = filtros.querySelector('[data-rd-pipeline="busca"] input[type="search"]');
    expect(busca?.getAttribute("placeholder")).toBe("Buscar negócio ou telefone");
    expect(filtros.querySelector('[data-rd-pipeline="busca"] svg')).not.toBeNull();
    const rotulos = [...filtros.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(rotulos).toContain("Todos os responsáveis");
    expect(rotulos).toContain("Parados há mais de 7 dias");
    expect(rotulos.some((r) => r?.startsWith("Mais filtros"))).toBe(true);
    // Os secundários ficam recolhidos em "Mais filtros".
    expect(rotulos.some((r) => r?.startsWith("Status"))).toBe(false);
    const acoes = filtros.querySelector('[data-rd-pipeline="filtros-acoes"]') as HTMLElement;
    expect(acoes.querySelector('[data-testid="editar-cartao"]')).not.toBeNull();
    // A densidade continua alcançável, recolhida no "⋯".
    expect(acoes.querySelector('[data-rd-pipeline="mais-acoes"] [data-testid="densidade-do-quadro"]')).not.toBeNull();
  });

  it("Parados há mais de 7 dias grava a última movimentação até hoje − 8 dias", async () => {
    const c = await tela(true);
    const botao = c.querySelector('[data-testid="filtro-parados"]') as HTMLButtonElement;
    expect(botao.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(botao);
    expect(h.replace).toHaveBeenCalledTimes(1);
    expect(String(h.replace.mock.calls[0]?.[0])).toMatch(/mov_ate=\d{4}-\d{2}-\d{2}/);
  });

  it("Mais filtros abre os filtros secundários de sempre", async () => {
    const c = await tela(true);
    const mais = [...c.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Mais filtros"));
    fireEvent.click(mais as HTMLButtonElement);
    const lista = document.querySelector('[data-rd-pipeline="mais-filtros-lista"]');
    expect(lista?.textContent).toContain("Status");
    expect(lista?.textContent).toContain("Apenas atrasados");
  });
});

describe("limiteDosParados", () => {
  it("hoje − 8 dias no fuso da organização (o card de 8d entra, o de 7d não)", async () => {
    const { limiteDosParados } = await import("@/components/kanban/FilterBar");
    expect(limiteDosParados(new Date("2026-11-26T12:00:00Z"), "America/Sao_Paulo")).toBe("2026-11-18");
    // 01:00 UTC do dia 27 ainda é dia 26 em São Paulo.
    expect(limiteDosParados(new Date("2026-11-27T01:00:00Z"), "America/Sao_Paulo")).toBe("2026-11-18");
  });
});
