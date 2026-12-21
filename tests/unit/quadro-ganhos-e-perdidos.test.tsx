/**
 * O BOTÃO "Exibir ganhos e perdidos" do quadro do funil (21/12/2026).
 *
 * A página e a FilterBar rodam de verdade; só a rede (useBoard) e o quadro são
 * dublados, para medir o que a página PEDE à rota e o que entrega ao quadro.
 *  - nasce escondido: a leitura sai sem `incluirFechados`;
 *  - fica entre "Parados há mais de 7 dias" e "Mais filtros";
 *  - o clique troca o texto, pede a leitura com os fechados e grava a escolha;
 *  - o quadro esconde as colunas pela RESPOSTA (`ganhos_e_perdidos_ocultos`).
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import { chaveDosGanhosEPerdidos } from "@/lib/kanban/ganhos-e-perdidos";
import type { Pipeline, Stage } from "@/lib/kanban/types";

const h = vi.hoisted(() => ({
  chamadas: [] as Array<{ enabled?: boolean; incluirFechados?: boolean }>,
  propsDoQuadro: [] as Array<{ ocultarFechados?: boolean }>,
  ocultosNaResposta: true,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/pipelines/p-1",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/hooks/kanban/useBoard", () => ({
  useBoard: (_id: string, _lead: string | null, opcoes: { enabled?: boolean; incluirFechados?: boolean }) => {
    h.chamadas.push(opcoes);
    return {
      data: {
        pipeline: { id: "p-1", name: "Vendas", vocabulary: null, settings: {}, is_archived: false },
        stages: [],
        leads: [],
        ganhos_e_perdidos_ocultos: h.ocultosNaResposta,
      },
      isLoading: false,
      error: null,
      pulses: [],
      realtimeStatus: "SUBSCRIBED",
      seguranca: { divergencias: 0, ultimaVerificacao: null },
    };
  },
}));
vi.mock("@/components/kanban/NewLeadDialog", () => ({ NewLeadDialog: () => null }));
vi.mock("@/components/kanban/BulkActionBar", () => ({ BulkActionBar: () => null }));
vi.mock("@/components/kanban/ListaDoFunil", () => ({ ListaDoFunil: () => null }));
vi.mock("@/components/kanban/KanbanBoard", () => ({
  KanbanBoard: (props: { ocultarFechados?: boolean }) => {
    h.propsDoQuadro.push(props);
    return <div data-testid="quadro" />;
  },
}));
vi.mock("@/components/kanban/EditarCartao", () => ({ BotaoEditarCartao: () => null }));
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

const ETAPAS = [{ id: "e-1", name: "Novo", position: 0, is_won: false, is_lost: false }] as unknown as Stage[];

async function tela(ligado: boolean) {
  const { PipelinePageClient } = await import("@/app/app/pipelines/[id]/_client");
  return render(
    <ProvedorDoRedesign ligado={ligado}>
      <PipelinePageClient
        pipelineId="p-1"
        initialName="Vendas"
        role="admin"
        funis={[{ id: "p-1", name: "Vendas" }] as unknown as Pipeline[]}
        funilInicial={{ id: "p-1", name: "Vendas", vocabulary: null, settings: {}, is_archived: false } as unknown as Pipeline}
        etapasIniciais={ETAPAS}
      />
    </ProvedorDoRedesign>,
  ).container;
}

beforeEach(() => {
  window.localStorage.clear();
  h.chamadas.length = 0;
  h.propsDoQuadro.length = 0;
  h.ocultosNaResposta = true;
});
afterEach(() => cleanup());

const botao = (c: HTMLElement) =>
  c.querySelector('[data-testid="alternar-ganhos-e-perdidos"]') as HTMLButtonElement | null;

describe("quadro — Exibir/Esconder ganhos e perdidos", () => {
  it("⭐ nasce escondido: a leitura habilitada sai sem os fechados", async () => {
    const c = await tela(true);
    expect(botao(c)?.textContent).toBe("Exibir ganhos e perdidos");
    expect(botao(c)?.getAttribute("aria-pressed")).toBe("false");
    const habilitadas = h.chamadas.filter((o) => o.enabled);
    expect(habilitadas.length).toBeGreaterThan(0);
    expect(habilitadas.every((o) => o.incluirFechados === false)).toBe(true);
    expect(h.propsDoQuadro.at(-1)?.ocultarFechados).toBe(true);
  });

  it("fica logo depois de Parados e antes de Mais filtros", async () => {
    const c = await tela(true);
    const filtros = c.querySelector('[data-rd-pipeline="filtros"]') as HTMLElement;
    const rotulos = [...filtros.querySelectorAll("button")].map((b) => b.textContent?.trim() ?? "");
    const parados = rotulos.indexOf("Parados há mais de 7 dias");
    const meu = rotulos.indexOf("Exibir ganhos e perdidos");
    const mais = rotulos.findIndex((r) => r.startsWith("Mais filtros"));
    expect(parados).toBeGreaterThanOrEqual(0);
    expect(meu).toBe(parados + 1);
    expect(mais).toBe(meu + 1);
    // Ícone decorativo, escondido do leitor de tela.
    expect(botao(c)?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("⭐ o clique troca o texto, pede os fechados e grava a escolha (por pessoa e funil)", async () => {
    const c = await tela(true);
    await act(async () => {
      fireEvent.click(botao(c)!);
    });
    expect(botao(c)?.textContent).toBe("Esconder ganhos e perdidos");
    expect(botao(c)?.getAttribute("aria-pressed")).toBe("true");
    expect(h.chamadas.at(-1)?.incluirFechados).toBe(true);
    expect(window.localStorage.getItem(chaveDosGanhosEPerdidos("u-1", "p-1"))).toBe("exibir");
  });

  it("a escolha gravada vale ao abrir de novo, sem leitura escondida antes", async () => {
    window.localStorage.setItem(chaveDosGanhosEPerdidos("u-1", "p-1"), "exibir");
    h.ocultosNaResposta = false;
    const c = await tela(true);
    expect(botao(c)?.textContent).toBe("Esconder ganhos e perdidos");
    // Nenhuma leitura HABILITADA saiu escondendo: o quadro esperou ler a escolha.
    expect(h.chamadas.filter((o) => o.enabled).every((o) => o.incluirFechados === true)).toBe(true);
    expect(h.propsDoQuadro.at(-1)?.ocultarFechados).toBe(false);
  });

  it("com o redesign desligado o botão também existe (senão não haveria como exibir)", async () => {
    const c = await tela(false);
    expect(botao(c)?.textContent).toBe("Exibir ganhos e perdidos");
  });
});
