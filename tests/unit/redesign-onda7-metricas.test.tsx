/**
 * ONDA 7 DO REDESIGN — Métricas (/app/metrics) igual ao protótipo v49
 * (Metricas.dc.html).
 *
 * (a) Chave DESLIGADA: filtro com o seletor "Período" de antes, meta do mês em
 *     cartão com cabeçalho, nenhuma marca `data-rd-*` e NENHUMA requisição do
 *     período anterior.
 * (b) Chave LIGADA: seletor segmentado de período, meta do mês em barra
 *     compacta e a variação dos cartões contra o período anterior (a rota é a
 *     mesma, com a janela anterior).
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
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/team/useTeamMembers", () => ({ useTeamMembers: () => ({ data: { data: [] } }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...resto }: { href: string; children: ReactNode }) => (
    <a href={href} {...resto}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

import { AbaNegocios } from "@/app/app/metrics/_components/AbaNegocios";
import { CartaoKpi } from "@/app/app/metrics/_components/graficos";
import { FiltrosDeDesempenho } from "@/app/app/metrics/_components/FiltrosDeDesempenho";
import { MetaDoMesPanel, type MetaDaEmpresa } from "@/app/app/metrics/_components/MetaDoMesPanel";
import { apiClient } from "@/lib/api/client";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import type { FiltrosDaTela } from "@/lib/metrics/desempenho";

const FILTROS: FiltrosDaTela = {
  aba: "negocios",
  atalho: "30d",
  de: null,
  ate: null,
  funil: null,
  atendente: null,
};
const JANELA = { from: "2026-10-28T03:00:00.000Z", to: "2026-11-27T03:00:00.000Z" };

const META: MetaDaEmpresa = {
  id: "m-1",
  escopo: "empresa",
  pipeline_id: null,
  pipeline_nome: null,
  alvo: 120,
  realizado: 83,
  percentual: 69,
  falta: 37,
  atingida: false,
};

function cartoes(criados: number, ganhos: number, perdidos: number) {
  const c = (quantidade: number) => ({ quantidade, valor_cents: quantidade * 1000 });
  return {
    criados: c(criados),
    ganhos: c(ganhos),
    perdidos: c(perdidos),
    em_aberto: c(5),
    carteira: c(9),
  };
}

function dados(c: ReturnType<typeof cartoes>) {
  return {
    data: {
      janela: JANELA,
      moeda: "BRL",
      fuso: "America/Sao_Paulo",
      fora_da_moeda: 0,
      cartoes: c,
      diario: [],
      etapas: [],
      funis: [],
      movimentacoes: { total: 0, por_etapa: [] },
      atendentes: [],
    },
  };
}

function Provedores({ ligado, children }: { ligado: boolean; children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <ProvedorDoRedesign ligado={ligado}>{children}</ProvedorDoRedesign>
    </QueryClientProvider>
  );
}

function filtros(ligado: boolean, onChange = vi.fn(), comAtendente = false) {
  return render(
    <Provedores ligado={ligado}>
      <FiltrosDeDesempenho
        filtros={FILTROS}
        onChange={onChange}
        funis={[]}
        podeEscolherAtendente={comAtendente}
        currentUserId="u-1"
      />
    </Provedores>,
  );
}

beforeEach(() => vi.mocked(apiClient.get).mockReset());
afterEach(cleanup);

describe("Métricas — filtro de período", () => {
  it("desligada: o seletor 'Período' de antes, sem segmentado nem marca", () => {
    const { container } = filtros(false);
    expect(screen.getByRole("combobox", { name: "Período" })).toBeTruthy();
    expect(container.querySelector("[data-rd-metricas]")).toBeNull();
    expect(screen.queryByRole("button", { name: "90 dias" })).toBeNull();
  });

  it("ligada: segmentado com todos os atalhos, o atual pressionado, e clicar muda o período", () => {
    const onChange = vi.fn();
    const { container } = filtros(true, onChange);
    const grupo = container.querySelector('[data-rd-metricas="periodo"]') as HTMLElement;
    expect(grupo).toBeTruthy();
    const rotulos = within(grupo)
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(rotulos).toEqual([
      "Hoje",
      "7 dias",
      "30 dias",
      "90 dias",
      "Este mês",
      "Mês passado",
      "Personalizado",
    ]);
    expect(
      within(grupo).getByRole("button", { name: "30 dias" }).getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(within(grupo).getByRole("button", { name: "90 dias" }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ atalho: "90d", de: null, ate: null }),
    );
    // As datas do "Personalizado" seguem alcançáveis.
    fireEvent.click(within(grupo).getByRole("button", { name: "Personalizado" }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ atalho: "personalizado" }));
  });
});

describe("Métricas — filtros soltos e cartões", () => {
  it("desligada: filtros em cartão com rótulos visíveis e sem período em texto", () => {
    const { container } = filtros(false);
    expect(container.querySelector("[data-testid='desempenho-filtros']")?.className).toContain("bg-card");
    expect(container.querySelector("label.sr-only")).toBeNull();
    expect(container.querySelector("[data-rd-metricas='periodo-texto']")).toBeNull();
  });

  it("ligada: selects soltos (rótulo só para leitor de tela), sem cartão, com o período em texto", () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: [] } as never);
    const { container } = filtros(true, vi.fn(), true);
    const barra = container.querySelector("[data-testid='desempenho-filtros']") as HTMLElement;
    expect(barra.className).not.toContain("bg-card");
    // O rótulo é o que fica invisível; o select (e a <label> que o envolve) não.
    expect(barra.querySelector("label.sr-only")).toBeNull();
    expect(barra.querySelector("label > span.sr-only")?.textContent).toBe("Funil");
    for (const nome of ["Funil", "Atendente"]) {
      const caixa = screen.getByRole("combobox", { name: nome });
      expect(caixa).toBeTruthy();
      for (let el: HTMLElement | null = caixa; el && el !== barra; el = el.parentElement) {
        expect(el.className).not.toMatch(/(^|\s)(sr-only|hidden)(\s|$)/);
      }
    }
    expect(screen.getByRole("combobox", { name: "Funil" }).textContent).toContain("Todos os funis");
    expect(screen.getByRole("combobox", { name: "Atendente" }).textContent).toContain("Todos os atendentes");
    expect(barra.querySelector("[data-rd-metricas='periodo-texto']")?.textContent).toMatch(/\d{4}/);
  });

  it("cartão KPI: a bolinha colorida só existe com a chave desligada", () => {
    const c = (ligado: boolean) =>
      render(
        <Provedores ligado={ligado}>
          <CartaoKpi titulo="Criados" valor="5" />
        </Provedores>,
      ).container.querySelector("[aria-hidden]");
    expect(c(false)).not.toBeNull();
    cleanup();
    expect(c(true)).toBeNull();
  });
});

describe("Métricas — meta do mês", () => {
  it("desligada: cartão com o cabeçalho 'Meta do mês · mês'", () => {
    const { container } = render(
      <Provedores ligado={false}>
        <MetaDoMesPanel
          estado="ok"
          periodo="2026-11-01"
          metas={[META]}
          podeConfigurar
          valores={null}
        />
      </Provedores>,
    );
    expect(container.querySelector("[data-slot='card-header']")).not.toBeNull();
    expect(container.querySelector("[data-rd-metricas]")).toBeNull();
    expect(container.querySelector("[data-meta='percentual']")?.textContent).toBe("69%");
  });

  it("ligada: barra compacta numa linha, com os mesmos números", () => {
    const { container } = render(
      <Provedores ligado>
        <MetaDoMesPanel
          estado="ok"
          periodo="2026-11-01"
          metas={[META]}
          podeConfigurar
          valores={null}
        />
      </Provedores>,
    );
    expect(container.querySelector("[data-rd-meta='compacta']")).not.toBeNull();
    expect(container.querySelector("[data-slot='card-header']")).toBeNull();
    const linha = container.querySelector("[data-rd-metricas='meta-linha']") as HTMLElement;
    expect(linha.textContent).toContain("Meta do mês");
    expect(linha.querySelector("[data-meta='realizado']")?.textContent).toBe("83");
    expect(linha.querySelector("[data-meta='alvo']")?.textContent).toBe("120");
    expect(linha.querySelector("[data-meta='percentual']")?.textContent).toBe("69%");
    expect((linha.querySelector("[data-meta='barra']") as HTMLElement).style.width).toBe("69%");
  });

  it("ligada sem meta: segue o cartão com a porta para definir a meta", () => {
    render(
      <Provedores ligado>
        <MetaDoMesPanel estado="vazio" periodo={null} metas={[]} podeConfigurar valores={null} />
      </Provedores>,
    );
    expect(screen.getByText("Definir a meta")).toBeTruthy();
  });
});

describe("Métricas — variação dos cartões", () => {
  function simular() {
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      const from = new URL(url, "http://x").searchParams.get("from");
      // O período anterior termina onde o atual começa.
      return from === JANELA.from ? dados(cartoes(100, 20, 10)) : dados(cartoes(50, 10, 20));
    });
  }
  const tela = (ligado: boolean) =>
    render(
      <Provedores ligado={ligado}>
        <AbaNegocios
          query={`from=${encodeURIComponent(JANELA.from)}&to=${encodeURIComponent(JANELA.to)}`}
          janela={JANELA}
          funilEscolhido={false}
          podeVerPerdas={false}
          perdasDaEmpresaToda={false}
          currentUserId="u-1"
        />
      </Provedores>,
    );

  it("ligada: criados +100%, ganhos +100% e perdidos -50% (menos perda é bom); carteira sem variação", async () => {
    simular();
    const { container } = tela(true);
    await waitFor(() =>
      expect(container.querySelectorAll("[data-rd-metricas='kpi-variacao']").length).toBe(3),
    );
    const v = (id: string) =>
      container.querySelector(
        `[data-testid='cartao-${id}'] [data-rd-metricas='kpi-variacao']`,
      ) as HTMLElement;
    expect(v("criados").textContent).toContain("+100");
    expect(v("criados").textContent).toContain("vs. período anterior");
    expect(v("criados").className).toContain("text-success");
    expect(v("perdidos").textContent).toContain("-50");
    expect(v("perdidos").className).toContain("text-success");
    expect(
      container.querySelector("[data-testid='cartao-carteira'] [data-rd-metricas='kpi-variacao']"),
    ).toBeNull();
    expect(
      container.querySelector("[data-testid='cartao-em_aberto'] [data-rd-metricas='kpi-variacao']"),
    ).toBeNull();
  });

  it("desligada: nenhuma variação e só UMA consulta dos cartões (a do período atual)", async () => {
    simular();
    const { container } = tela(false);
    await waitFor(() =>
      expect(container.querySelector("[data-testid='cartao-criados']")).not.toBeNull(),
    );
    expect(container.querySelector("[data-rd-metricas]")).toBeNull();
    const dosCartoes = vi
      .mocked(apiClient.get)
      .mock.calls.map((c) => String(c[0]))
      .filter((u) => u.startsWith("/api/v1/metrics/negocios?"));
    expect(dosCartoes).toHaveLength(1);
  });
});

describe("Métricas — CSS", () => {
  it("o bloco da onda 7 só tem seletores sob a chave ligada e fica antes de 'onda5 plataforma'", () => {
    const css = fs.readFileSync(path.join(__dirname, "..", "..", "app", "globals.css"), "utf8");
    const ini = css.indexOf("/* redesign: onda7 metricas ─");
    const fim = css.indexOf("/* redesign: onda7 metricas — fim");
    expect(ini).toBeGreaterThan(0);
    expect(fim).toBeGreaterThan(ini);
    expect(fim).toBeLessThan(css.indexOf("/* redesign: onda5 plataforma ─"));
    const bloco = css.slice(ini, fim).replace(/\/\*[\s\S]*?\*\//g, "");
    const seletores = bloco
      .split("{")
      .slice(0, -1)
      .map((p) => p.split("}").pop()!.trim())
      .filter((s) => s && !s.startsWith("@media"));
    expect(seletores.length).toBeGreaterThan(5);
    for (const s of seletores) expect(s.startsWith('[data-redesign="ligado"]')).toBe(true);
  });
});
