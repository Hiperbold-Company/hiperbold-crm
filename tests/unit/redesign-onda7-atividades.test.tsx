/**
 * ONDA 7 DO REDESIGN — Atividades (/app/activities) igual ao protótipo v49
 * (Atividades.dc.html).
 *
 * (a) Chave DESLIGADA: o relatório sai como sempre — sem tabela por ator, sem
 *     `<details>` recolhendo a linha do tempo.
 * (b) Chave LIGADA: aparecem os números do período, a busca, os chips
 *     Todos/Pessoas/Agentes de IA e a tabela por ator; o que a tela já fazia
 *     (gráficos, rankings, linha do tempo) continua no DOM, recolhido.
 *
 * A fronteira dublada são os hooks de dados, não o código da tela.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/activities",
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [] }),
}));

const relatorio = {
  total: 20,
  resumo: { pessoas: 12, agentes: 6, automatico: 2 },
  atores: [
    { chave: "u1", nome: "Rosana Silva", actorKind: "user", forma: "filled", userId: "u1", agentId: null, quantidade: 12, fatia: 60 },
    { chave: "a1", nome: "Sofia (SDR)", actorKind: "agent", forma: "ring", userId: null, agentId: "a1", quantidade: 6, fatia: 30 },
    { chave: "s", nome: "Automático", actorKind: null, forma: "dashed", userId: null, agentId: null, quantidade: 2, fatia: 10 },
  ],
  tipos: [
    { type: "stage_changed", rotulo: "Mudou de estágio", quantidade: 9, fatia: 45 },
    { type: "note", rotulo: "Anotação", quantidade: 11, fatia: 55 },
  ],
  dias: [{ data: "2026-11-26", rotulo: "26/11", quantidade: 20 }],
  atividades: [],
  truncado: false,
  vocabulario: { lead: "Lead", deal: "Negócio", won: "Ganho", lost: "Perdido" },
};

vi.mock("@/hooks/reports/useActivityReport", () => ({
  useActivityReport: () => ({ data: { data: relatorio }, isLoading: false, isError: false }),
}));

import { ActivityReportClient } from "@/app/app/activities/_components/ActivityReportClient";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

function montar(ligado: boolean | null) {
  const filho: ReactNode = <ActivityReportClient />;
  return render(
    ligado === null ? filho : <ProvedorDoRedesign ligado={ligado}>{filho}</ProvedorDoRedesign>,
  );
}

afterEach(cleanup);

describe("Atividades com a chave DESLIGADA: a tela de sempre", () => {
  it("sem tabela por ator nem recolhimento, igual a sem provedor", () => {
    const a = montar(false);
    const htmlDesligada = a.container.innerHTML;
    expect(a.container.querySelector("[data-rd-atividades]")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByTestId("serie-diaria")).toBeTruthy();
    cleanup();
    const b = montar(null);
    expect(b.container.innerHTML).toBe(htmlDesligada);
  });
});

describe("Atividades com a chave LIGADA: as peças do protótipo", () => {
  it("números do período, busca, chips e a tabela por ator", () => {
    const { container } = montar(true);
    const resumo = container.querySelector('[data-rd-atividades="resumo"]') as HTMLElement;
    expect(within(resumo).getByText("20")).toBeTruthy();
    expect(within(resumo).getByText("9")).toBeTruthy();
    expect(within(resumo).getByText("Negócios movidos")).toBeTruthy();
    expect(screen.getByLabelText("Buscar por pessoa ou agente")).toBeTruthy();
    const tabela = screen.getByTestId("tabela-por-ator");
    expect(within(tabela).getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Quem",
      "Acontecimentos",
      "Parcela",
    ]);
    expect(within(tabela).getByText("Rosana Silva")).toBeTruthy();
    expect(within(tabela).getByText("60%")).toBeTruthy();
    expect(screen.getByText("3 de 3 linhas")).toBeTruthy();
  });

  it("chips filtram por pessoas e agentes; busca filtra por nome; vazio limpa tudo", () => {
    montar(true);
    fireEvent.click(screen.getByRole("button", { name: /Pessoas/ }));
    let tabela = screen.getByTestId("tabela-por-ator");
    expect(within(tabela).queryByText("Sofia (SDR)")).toBeNull();
    expect(within(tabela).getByText("Rosana Silva")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Agentes de IA/ }));
    tabela = screen.getByTestId("tabela-por-ator");
    expect(within(tabela).getByText("Sofia (SDR)")).toBeTruthy();
    expect(within(tabela).queryByText("Rosana Silva")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Todos/ }));
    fireEvent.change(screen.getByLabelText("Buscar por pessoa ou agente"), { target: { value: "zzz" } });
    expect(screen.getByText("Nenhuma linha encontrada")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Limpar busca e filtros" }));
    expect(screen.getByTestId("tabela-por-ator")).toBeTruthy();
  });

  it("o que a tela já fazia segue no DOM, recolhido em Mais opções", () => {
    const { container } = montar(true);
    const mais = container.querySelector('details[data-rd-atividades="mais"]') as HTMLDetailsElement;
    expect(mais.open).toBe(false);
    expect(within(mais).getByText("Ver linha do tempo e gráficos")).toBeTruthy();
    expect(within(mais).getByTestId("serie-diaria")).toBeTruthy();
    expect(within(mais).getByTestId("ranking-de-atores")).toBeTruthy();
    expect(within(mais).getByTestId("lista-de-atividades")).toBeTruthy();
  });
});

describe("Atividades ligada: período e atendente compactos na linha da busca", () => {
  it("os selects e o total entram junto da busca; os números são pequenos (13px/11px)", () => {
    const { container } = montar(true);
    const busca = screen.getByLabelText("Buscar por pessoa ou agente");
    const linha = busca.parentElement as HTMLElement;
    expect(within(linha).getByRole("combobox", { name: "Período" })).toBeTruthy();
    expect(within(linha).getByTestId("filtro-de-atendente")).toBeTruthy();
    expect(within(linha).getByTestId("total-de-atividades")).toBeTruthy();
    const resumo = container.querySelector('[data-rd-atividades="resumo"]') as HTMLElement;
    expect(resumo.querySelector("strong")?.className).toContain("rd-fs-13");
    expect(resumo.querySelector("span")?.className).toContain("rd-fs-11");
    // Só uma barra de seletores (não duplica no topo).
    expect(screen.getAllByRole("combobox", { name: "Período" })).toHaveLength(1);
  });

  it("fase 1c: pela equipe, pelos agentes e a contagem de cada tipo do relatório", () => {
    montar(true);
    expect(within(screen.getByTestId("kpi-pela-equipe")).getByText("12")).toBeTruthy();
    expect(within(screen.getByTestId("kpi-pelos-agentes")).getByText("6")).toBeTruthy();
    const itens = within(screen.getByTestId("contagem-por-tipo"))
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(itens).toEqual(["Mudou de estágio9", "Anotação11"]);
  });

  it("fase 1c: tipo fora do vocabulário aparece com o código cru, sem quebrar", () => {
    relatorio.tipos.push({ type: "tipo_do_clone", rotulo: "Atividade registrada", quantidade: 3, fatia: 0 });
    try {
      montar(true);
      const itens = within(screen.getByTestId("contagem-por-tipo"))
        .getAllByRole("listitem")
        .map((li) => li.textContent);
      expect(itens).toContain("tipo_do_clone3");
    } finally {
      relatorio.tipos.pop();
    }
  });

  it("fase 1c desligada: nada disso aparece", () => {
    montar(false);
    expect(screen.queryByTestId("contagem-por-tipo")).toBeNull();
    expect(screen.queryByTestId("kpi-pela-equipe")).toBeNull();
  });

  it("desligada: os selects seguem na faixa de cima, fora da busca", () => {
    montar(false);
    expect(screen.getAllByRole("combobox", { name: "Período" })).toHaveLength(1);
    expect(screen.getByTestId("total-de-atividades")).toBeTruthy();
  });
});
