/**
 * FASE 7 — design dos filtros novos do Desempenho (redesign v49).
 *
 * Redesign ligado:
 *   · o campo do período personalizado leva a marca do campo do v49
 *     (`data-rd-periodo="campo"`) e, com ele na barra, o período em texto some
 *     (era o mesmo intervalo escrito duas vezes);
 *   · no calendário, a faixa escolhida se lê: início e fim marcados como pontas,
 *     os dias do meio como faixa (`data-faixa`);
 *   · a tag fora da aba Negócios: o seletor desabilitado diz o porquê no
 *     `title`, e o aviso fica NA LINHA do seletor (`data-rd-metricas="tag-aviso"`).
 * Visual de antes: nenhuma marca nova.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/team/useTeamMembers", () => ({ useTeamMembers: () => ({ data: { data: [] } }) }));

import { CampoDePeriodo } from "@/app/app/metrics/_components/CampoDePeriodo";
import { FiltrosDeDesempenho } from "@/app/app/metrics/_components/FiltrosDeDesempenho";
import type { FiltrosDaTela } from "@/lib/metrics/desempenho";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

afterEach(cleanup);

const comRedesign = (no: ReactNode, ligado: boolean) =>
  render(createElement(ProvedorDoRedesign, { ligado, children: no }));

const BASE: FiltrosDaTela = {
  aba: "origens",
  atalho: "personalizado",
  de: "2026-11-03",
  ate: "2026-11-06",
  funil: null,
  atendente: null,
  tag: "vip",
};

function barra(ligado: boolean, extra: Partial<FiltrosDaTela> = {}, tagAplicavel = false) {
  return comRedesign(
    createElement(FiltrosDeDesempenho, {
      filtros: { ...BASE, ...extra },
      onChange: vi.fn(),
      funis: [],
      podeEscolherAtendente: false,
      currentUserId: "u1",
      tags: [{ chave: "vip", rotulo: "vip", quantidade: 3 }],
      tagAplicavel,
    }),
    ligado,
  );
}

describe("Filtros do Desempenho — redesign ligado", () => {
  it("período personalizado: o campo tem a marca do v49 e o texto repetido some", () => {
    const { container } = barra(true);
    expect(screen.getByTestId("campo-do-periodo").getAttribute("data-rd-periodo")).toBe("campo");
    expect(container.querySelector('[data-rd-metricas="periodo-texto"]')).toBeNull();
  });

  it("atalho comum: segue o período em texto", () => {
    const { container } = barra(true, { atalho: "30d", de: null, ate: null });
    expect(container.querySelector('[data-rd-metricas="periodo-texto"]')).not.toBeNull();
  });

  it("tag fora da aba Negócios: o porquê no title e o aviso na linha do seletor", () => {
    const { container } = barra(true);
    const seletor = screen.getByTestId("filtro-de-tag");
    expect(seletor.closest("[title]")?.getAttribute("title")).toBe(
      "A tag vale só para a aba Negócios.",
    );
    const aviso = container.querySelector('[data-rd-metricas="tag-aviso"]') as HTMLElement;
    expect(aviso?.textContent).toBe("A tag vale só para a aba Negócios.");
    expect(aviso.parentElement?.contains(seletor)).toBe(true);
  });

  it("tag na aba Negócios: sem title nem aviso", () => {
    const { container } = barra(true, {}, true);
    expect(screen.getByTestId("filtro-de-tag").closest("[title]")).toBeNull();
    expect(container.querySelector('[data-rd-metricas="tag-aviso"]')).toBeNull();
  });
});

describe("Calendário do período — redesign ligado", () => {
  it("início e fim são pontas; os dias do meio são faixa", () => {
    comRedesign(
      createElement(CampoDePeriodo, {
        periodo: { de: "2026-11-03", ate: "2026-11-06" },
        aoMudar: vi.fn(),
      }),
      true,
    );
    fireEvent.click(screen.getByTestId("campo-do-periodo"));
    const faixa = (d: string) =>
      document.querySelector(`[data-dia="${d}"]`)?.getAttribute("data-faixa") ?? null;
    expect(faixa("2026-11-03")).toBe("inicio");
    expect(faixa("2026-11-04")).toBe("meio");
    expect(faixa("2026-11-05")).toBe("meio");
    expect(faixa("2026-11-06")).toBe("fim");
    expect(faixa("2026-11-07")).toBeNull();
    expect(
      screen.getByTestId("calendario-do-periodo").closest('[data-rd-periodo="calendario"]'),
    ).not.toBeNull();
  });
});

describe("Visual de antes", () => {
  it("nenhuma marca nova e o período em texto não existe", () => {
    const { container } = barra(false);
    expect(container.querySelector("[data-rd-periodo]")).toBeNull();
    expect(container.querySelector('[data-rd-metricas="tag-aviso"]')).toBeNull();
    expect(screen.getByTestId("filtro-de-tag").closest("[title]")).toBeNull();
    fireEvent.click(screen.getByTestId("campo-do-periodo"));
    expect(document.querySelector("[data-faixa]")).toBeNull();
  });
});
