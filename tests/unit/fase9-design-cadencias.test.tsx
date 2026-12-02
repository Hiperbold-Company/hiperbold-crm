/**
 * FASE 9 — design das cadências de e-mail (redesign v49).
 *
 * Redesign ligado:
 *   · cada cartão do fluxo leva o papel do v49 (`data-rd-cadencia="no-quando|no-entao|
 *     no-espera|no-se|no-fim"`), e o gatilho é "quando";
 *   · o painel do passo abre com o cabeçalho do EditorAutomacao: tipo, título e ajuda;
 *   · a tela de Configurações › Cadências ganha a marca da página.
 * Visual de antes: nenhuma marca `data-rd-cadencia(s)` e o cabeçalho antigo do painel.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { CanvasDoFluxo } from "@/app/app/cadencias/[id]/_components/CanvasDoFluxo";
import { PainelDoPasso } from "@/app/app/cadencias/[id]/_components/PainelDoPasso";
import { Configuracao } from "@/app/app/settings/cadencias/Configuracao";
import { configuracaoPadrao } from "@/lib/cadencias/exemplos";
import type { Passo } from "@/lib/cadencias/tipos";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

afterEach(cleanup);

const PASSOS: Passo[] = [
  { id: "p-email", tipo: "email", assunto: "Oi", corpo: "Olá", mesmaConversa: false },
  { id: "p-espera", tipo: "espera", diasUteis: 2 },
];

function montar(no: ReactNode, ligado: boolean) {
  return render(createElement(ProvedorDoRedesign, { ligado, children: no }));
}

function canvas() {
  return createElement(CanvasDoFluxo, {
    passos: PASSOS,
    configuracao: configuracaoPadrao(),
    numeros: new Map([
      ["p-email", 1],
      ["p-espera", 2],
    ]),
    erros: new Map(),
    selecionado: "p-email",
    somenteLeitura: false,
    onSelecionar: vi.fn(),
    onInserir: vi.fn(),
    onDuplicar: vi.fn(),
    onExcluir: vi.fn(),
    onAbrirConfiguracoes: vi.fn(),
  });
}

function painel() {
  return createElement(PainelDoPasso, {
    passo: PASSOS[1]!,
    numero: 2,
    erros: [],
    podeResponderNaMesmaConversa: false,
    somenteLeitura: false,
    onMudar: vi.fn(),
    onExcluir: vi.fn(),
    onFechar: vi.fn(),
  });
}

describe("fase 9 — fluxo da cadência", () => {
  it("ligado: cada cartão leva o papel do v49", () => {
    montar(canvas(), true);
    expect(screen.getByTestId("gatilho-cadencia")).toHaveAttribute("data-rd-cadencia", "no-quando");
    expect(screen.getByTestId("passo-p-email")).toHaveAttribute("data-rd-cadencia", "no-entao");
    expect(screen.getByTestId("passo-p-espera")).toHaveAttribute("data-rd-cadencia", "no-espera");
    expect(screen.getByTestId("fim-cadencia")).toHaveAttribute("data-rd-cadencia", "no-fim");
    expect(screen.getByTestId("canvas-cadencia")).toHaveAttribute("data-rd-cadencia", "tela");
  });

  it("desligado: nenhuma marca do redesign", () => {
    const { container } = montar(canvas(), false);
    expect(container.querySelector("[data-rd-cadencia]")).toBeNull();
  });
});

describe("fase 9 — painel do passo", () => {
  it("ligado: cabeçalho do EditorAutomacao com título e ajuda", () => {
    montar(painel(), true);
    const aside = screen.getByTestId("painel-do-passo");
    expect(aside).toHaveAttribute("data-rd-cadencia", "painel");
    expect(screen.getByRole("heading", { name: "2. Aguardar" })).toHaveAttribute(
      "data-rd-cadencia",
      "painel-titulo",
    );
    expect(screen.getByText("Espera alguns dias úteis antes do próximo passo.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fechar" })).toBeInTheDocument();
  });

  it("ligado: o ramo mostra o tipo «Se» e leva o papel do v49", () => {
    const ramo = {
      id: "p-ramo",
      tipo: "ramo",
      condicao: { tipo: "abriu", vezes: 1, dentroDeDias: 3 },
      sim: [],
      nao: [],
    } as unknown as Passo;
    montar(
      createElement(PainelDoPasso, {
        passo: ramo,
        numero: 3,
        erros: [],
        podeResponderNaMesmaConversa: false,
        somenteLeitura: false,
        onMudar: vi.fn(),
        onExcluir: vi.fn(),
        onFechar: vi.fn(),
      }),
      true,
    );
    expect(screen.getByText("Se")).toHaveAttribute("data-rd-cadencia", "painel-tipo");
    expect(screen.getByText("Se").closest("header")).toHaveAttribute("data-rd-papel", "no-se");
  });

  it("desligado: cabeçalho antigo, sem a ajuda nem marcas", () => {
    const { container } = montar(painel(), false);
    expect(screen.getByRole("heading", { name: "2. Aguardar" })).toBeInTheDocument();
    expect(screen.queryByText("Espera alguns dias úteis antes do próximo passo.")).toBeNull();
    expect(container.querySelector("[data-rd-cadencia]")).toBeNull();
  });
});

describe("fase 9 — Configurações › Cadências", () => {
  it("marca a página só com a chave ligada", () => {
    const ligado = montar(createElement(Configuracao, { enabled: true }), true);
    expect(ligado.container.querySelector('[data-rd-cadencias="configuracao"]')).not.toBeNull();
    cleanup();
    const desligado = montar(createElement(Configuracao, { enabled: true }), false);
    expect(desligado.container.querySelector("[data-rd-cadencias]")).toBeNull();
  });
});
