/**
 * FASE 4 — design da meta por vendedor (redesign v49).
 *
 * Desempenho (MetaDoMesPanel, redesign ligado e estado "ok"):
 *   · toda meta vira a LINHA COMPACTA do v49 (`meta-linha`): título, legenda,
 *     barra e percentual — inclusive as de receita, que antes empilhavam;
 *   · primeiro o que é da empresa (vendas e receita), depois a seção
 *     "Por vendedor" com as metas de cada vendedor (vendas e receita);
 *   · sem meta de vendedor, a seção "Por vendedor" não aparece;
 *   · os marcadores `data-meta*` seguem os mesmos (as outras suítes os leem).
 * Visual de antes (redesign desligado): nada muda — nenhuma `meta-linha`.
 *
 * Configurações › Meta de vendas: o seletor "De quem é a meta" ganha a marca
 * do campo do redesign (`data-rd-ajustes="campo"`) só com o redesign ligado.
 */
import { createElement, type ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MetaDoMesPanel, type MetaDaEmpresa } from "@/app/app/metrics/_components/MetaDoMesPanel";
import type { AssignableMember } from "@/hooks/inbox/useAssignableMembers";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import type { ProgressoDaReceita, ProgressoDaReceitaDoVendedor } from "@/lib/metas/receita";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const ANA = "11111111-1111-4111-8111-111111111111";

const h = vi.hoisted(() => ({ equipe: { data: [] as AssignableMember[] } }));

vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: h.equipe.data, isLoading: false, refetch: vi.fn() }),
}));
vi.mock("@/app/actions/settings/definirMetaMensal", () => ({
  definirMetaMensal: vi.fn(async () => ({ ok: true })),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const { FormularioDaMeta } = await import("@/app/app/settings/metas/_form");

afterEach(cleanup);

function comTudo(no: ReactNode, redesign: boolean) {
  return render(
    createElement(IdiomaProvider, {
      locale: "pt-BR",
      children: createElement(ProvedorDoRedesign, { ligado: redesign, children: no }),
    }),
  );
}

const EMPRESA: MetaDaEmpresa = {
  id: "m-emp",
  escopo: "empresa",
  pipeline_id: null,
  pipeline_nome: null,
  vendedor_id: null,
  vendedor_nome: null,
  projecao: null,
  alvo: 10,
  realizado: 5,
  percentual: 50,
  falta: 5,
  atingida: false,
};

const DA_ANA: MetaDaEmpresa = {
  ...EMPRESA,
  id: "m-ana",
  escopo: "vendedor",
  vendedor_id: ANA,
  vendedor_nome: "Ana Souza",
  projecao: 6,
  alvo: 4,
  realizado: 3,
  percentual: 75,
  falta: 1,
};

const RECEITA_EMPRESA: ProgressoDaReceita = {
  alvo_cents: 1_000_000,
  realizado_cents: 250_000,
  percentual: 25,
  falta_cents: 750_000,
  atingida: false,
  moeda: "BRL",
  parcial: false,
};

const RECEITA_DA_ANA: ProgressoDaReceitaDoVendedor = {
  id: "r-ana",
  vendedor_id: ANA,
  vendedor_nome: "Ana Souza",
  alvo_cents: 200_000,
  realizado_cents: 80_000,
  percentual: 40,
  falta_cents: 120_000,
  atingida: false,
  moeda: "BRL",
  parcial: false,
  projecao_cents: 160_000,
};

function painel(redesign: boolean, extra: Partial<Parameters<typeof MetaDoMesPanel>[0]> = {}) {
  return comTudo(
    createElement(MetaDoMesPanel, {
      estado: "ok",
      periodo: "2026-12-01",
      metas: [DA_ANA, EMPRESA],
      podeConfigurar: true,
      valores: null,
      metaReceita: RECEITA_EMPRESA,
      metasReceitaVendedores: [RECEITA_DA_ANA],
      ...extra,
    }),
    redesign,
  );
}

const linhas = (c: HTMLElement) =>
  Array.from(c.querySelectorAll<HTMLElement>('[data-rd-metricas="meta-linha"]'));

describe("Desempenho — redesign ligado", () => {
  it("toda meta vira linha compacta: vendas e receita, da empresa e da Ana", () => {
    const { container } = painel(true);
    expect(linhas(container)).toHaveLength(4);
    // A receita da empresa e a da Ana também são linhas, com os marcadores de sempre.
    const receitaEmpresa = container.querySelector('[data-meta-receita="bloco"]') as HTMLElement;
    expect(receitaEmpresa.getAttribute("data-rd-metricas")).toBe("meta-linha");
    expect(receitaEmpresa.querySelector('[data-meta-receita="percentual"]')?.textContent).toBe(
      "25%",
    );
    const receitaAna = container.querySelector(
      `[data-meta-receita-vendedor="${ANA}"]`,
    ) as HTMLElement;
    expect(receitaAna.getAttribute("data-rd-metricas")).toBe("meta-linha");
    expect(receitaAna.querySelector('[data-meta-receita="projecao"]')?.textContent).toMatch(
      /1\.600,00/,
    );
    expect(
      (receitaAna.querySelector('[data-meta-receita="barra"]') as HTMLElement).style.width,
    ).toBe("40%");
  });

  it("a empresa vem primeiro; depois a seção 'Por vendedor' com as metas de cada um", () => {
    const { container } = painel(true);
    const titulo = container.querySelector('[data-rd-metricas="meta-secao"]') as HTMLElement;
    expect(titulo?.textContent).toBe("Por vendedor");
    const ordem = linhas(container).map((l) =>
      titulo.compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING ? "depois" : "antes",
    );
    // Empresa (vendas, receita) antes do título; Ana (vendas, receita) depois.
    expect(ordem).toEqual(["antes", "antes", "depois", "depois"]);
    const [vendasEmpresa, , vendasAna, receitaAna] = linhas(container) as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(vendasEmpresa.textContent).not.toContain("Ana Souza");
    expect(vendasAna.textContent).toContain("Ana Souza");
    expect(vendasAna.querySelector('[data-meta="projecao"]')?.textContent).toBe("6");
    expect(receitaAna.textContent).toContain("Ana Souza");
  });

  it("sem meta de vendedor, a seção 'Por vendedor' não aparece", () => {
    const { container } = painel(true, { metas: [EMPRESA], metasReceitaVendedores: [] });
    expect(container.querySelector('[data-rd-metricas="meta-secao"]')).toBeNull();
    expect(linhas(container)).toHaveLength(2);
  });

  it("só meta de receita do vendedor já abre a seção", () => {
    const { container } = painel(true, { metas: [EMPRESA], metaReceita: null });
    expect(container.querySelector('[data-rd-metricas="meta-secao"]')?.textContent).toBe(
      "Por vendedor",
    );
    expect(linhas(container)).toHaveLength(2);
  });
});

describe("Desempenho — visual de antes", () => {
  it("nada de linha compacta nem seção por vendedor", () => {
    const { container } = painel(false);
    expect(linhas(container)).toHaveLength(0);
    expect(container.querySelector('[data-rd-metricas="meta-secao"]')).toBeNull();
    expect(container.querySelector(`[data-meta-receita-vendedor="${ANA}"]`)).not.toBeNull();
  });
});

describe("Configurações › Meta de vendas — seletor do dono", () => {
  function formulario(redesign: boolean) {
    h.equipe = { data: [{ user_id: ANA, full_name: "Ana Souza", role: "agent" }] };
    return comTudo(
      createElement(FormularioDaMeta, { mes: "2026-12", moeda: "BRL", metas: [] }),
      redesign,
    );
  }

  it("redesign ligado: o seletor leva a marca do campo", () => {
    formulario(true);
    expect(document.getElementById("dono-da-meta")?.getAttribute("data-rd-ajustes")).toBe("campo");
  });

  it("redesign desligado: o seletor fica como era", () => {
    formulario(false);
    expect(document.getElementById("dono-da-meta")?.hasAttribute("data-rd-ajustes")).toBe(false);
  });
});
