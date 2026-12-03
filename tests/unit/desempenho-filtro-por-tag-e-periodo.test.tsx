/**
 * DESEMPENHO — filtro pela TAG DO NEGÓCIO e período personalizado num CAMPO SÓ
 * com calendário (migration 1057; seletor trazido do oficial).
 *
 * (a) O campo do período: mostra o intervalo, o calendário aplica com dois
 *     cliques (em qualquer ordem), anda pelo teclado e troca de mês.
 * (b) A URL e a rota: tag normalizada (lower/trim), teto de tamanho, ida e volta
 *     pela URL, a query da API, e o literal de array que a lista manda ao banco.
 * (c) A tela: o seletor aparece com as tags em uso, aplica, limpa; fora da aba
 *     Negócios fica desabilitado e avisa; a query de Negócios leva a tag e a das
 *     outras abas não.
 *
 * A fronteira dublada é a rede (`apiClient`) e o roteador do Next, não o código
 * da tela. A régua no banco é provada em
 * `tests/invariants/desempenho-filtro-por-tag.test.ts`.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

beforeAll(() => {
  // jsdom não implementa captura de ponteiro; o Select do Radix a lê antes de abrir.
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/team/useTeamMembers", () => ({ useTeamMembers: () => ({ data: { data: [] } }) }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

const navegacao = vi.hoisted(() => ({ busca: "", replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: navegacao.replace, push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/app/metrics",
  useSearchParams: () => new URLSearchParams(navegacao.busca),
}));

import { CampoDePeriodo, diasDoMes, periodoDosCliques, somarDias } from "@/app/app/metrics/_components/CampoDePeriodo";
import { FiltrosDeDesempenho, type TagDoFiltro } from "@/app/app/metrics/_components/FiltrosDeDesempenho";
import { MetricsClient } from "@/app/app/metrics/_components/MetricsClient";
import { apiClient } from "@/lib/api/client";
import {
  TAG_MAXIMA,
  filtroDaQuery,
  filtrosParaUrl,
  lerFiltrosDaUrl,
  literalDeArrayDoPostgres,
  normalizarTagDoFiltro,
  queryDaApi,
  type FiltrosDaTela,
} from "@/lib/metrics/desempenho";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const sp = (s: string) => new URLSearchParams(s);

function Provedores({ children, ligado = false }: { children: ReactNode; ligado?: boolean }) {
  const [qc] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={qc}>
      <ProvedorDoRedesign ligado={ligado}>{children}</ProvedorDoRedesign>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.mocked(apiClient.get).mockReset();
  navegacao.replace.mockReset();
  navegacao.busca = "";
});
afterEach(cleanup);

// ─── (a) o campo do período ──────────────────────────────────────────────────

describe("CampoDePeriodo — contas do calendário", () => {
  it("a grade de novembro de 2026 começa no domingo, sem casa vazia, e tem 30 dias", () => {
    const g = diasDoMes("2026-11");
    expect(g[0]).toBe("2026-11-01");
    expect(g.filter(Boolean)).toHaveLength(30);
    // 01/12/2026 é uma terça: duas casas vazias antes.
    expect(diasDoMes("2026-12").slice(0, 3)).toEqual([null, null, "2026-12-01"]);
  });
  it("somar dias atravessa mês e ano", () => {
    expect(somarDias("2026-12-31", 1)).toBe("2027-01-01");
    expect(somarDias("2026-03-01", -1)).toBe("2026-02-28");
  });
  it("o segundo clique antes do primeiro troca os dois de lugar", () => {
    expect(periodoDosCliques("2026-11-10", "2026-11-03")).toEqual({ de: "2026-11-03", ate: "2026-11-10" });
    expect(periodoDosCliques("2026-11-03", "2026-11-03")).toEqual({ de: "2026-11-03", ate: "2026-11-03" });
  });
});

describe("CampoDePeriodo — na tela", () => {
  function montar() {
    const aoMudar = vi.fn();
    render(
      <Provedores>
        <CampoDePeriodo periodo={{ de: "2026-11-01", ate: "2026-11-19" }} aoMudar={aoMudar} />
      </Provedores>,
    );
    return { aoMudar };
  }

  it("um campo só com o intervalo; dois cliques no calendário aplicam (em qualquer ordem)", async () => {
    const { aoMudar } = montar();
    const campo = screen.getByRole("button", { name: "Escolher o período" });
    expect(campo.textContent).toContain("01/11/2026 - 19/11/2026");
    fireEvent.click(campo);
    const cal = await screen.findByTestId("calendario-do-periodo");
    expect(within(cal).getByText("Clique no dia inicial e depois no final.")).toBeTruthy();
    fireEvent.click(cal.querySelector('[data-dia="2026-11-20"]')!);
    expect(within(cal).getByText("Agora clique no dia final.")).toBeTruthy();
    expect(aoMudar).not.toHaveBeenCalled();
    fireEvent.click(cal.querySelector('[data-dia="2026-11-05"]')!);
    expect(aoMudar).toHaveBeenCalledWith({ de: "2026-11-05", ate: "2026-11-20" });
    await waitFor(() => expect(screen.queryByTestId("calendario-do-periodo")).toBeNull());
  });

  it("o intervalo atual aparece marcado e os botões trocam de mês", async () => {
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Escolher o período" }));
    const cal = await screen.findByTestId("calendario-do-periodo");
    expect(cal.querySelector('[data-dia="2026-11-10"]')!.getAttribute("aria-pressed")).toBe("true");
    expect(cal.querySelector('[data-dia="2026-11-25"]')!.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(within(cal).getByRole("button", { name: "Próximo mês" }));
    expect(cal.querySelector('[data-dia="2026-12-01"]')).not.toBeNull();
    fireEvent.click(within(cal).getByRole("button", { name: "Mês anterior" }));
    fireEvent.click(within(cal).getByRole("button", { name: "Mês anterior" }));
    expect(cal.querySelector('[data-dia="2026-10-31"]')).not.toBeNull();
  });

  it("teclado: o último dia tem o foco, setas andam dia e semana (trocando o mês), Enter marca", async () => {
    const { aoMudar } = montar();
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole("button", { name: "Escolher o período" }));
    const cal = await screen.findByTestId("calendario-do-periodo");
    const dia = (d: string) => cal.querySelector(`[data-dia="${d}"]`) as HTMLElement;
    expect(dia("2026-11-19").getAttribute("tabindex")).toBe("0");
    expect(dia("2026-11-18").getAttribute("tabindex")).toBe("-1");

    act(() => dia("2026-11-19").focus());
    fireEvent.keyDown(dia("2026-11-19"), { key: "ArrowRight" });
    await waitFor(() => expect(document.activeElement).toBe(dia("2026-11-20")));
    fireEvent.keyDown(dia("2026-11-20"), { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(dia("2026-11-27")));
    // Uma semana depois de 27/11 é 04/12: o calendário vira o mês.
    fireEvent.keyDown(dia("2026-11-27"), { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement?.getAttribute("data-dia")).toBe("2026-12-04"));
    await user.keyboard("{Enter}");
    fireEvent.keyDown(dia("2026-12-04"), { key: "ArrowLeft" });
    await waitFor(() => expect(document.activeElement?.getAttribute("data-dia")).toBe("2026-12-03"));
    await user.keyboard("{Enter}");
    expect(aoMudar).toHaveBeenCalledWith({ de: "2026-12-03", ate: "2026-12-04" });
  });
});

describe("FiltrosDeDesempenho — o personalizado vira um campo só", () => {
  it("sem os dois campos de data; o calendário escreve de/até no filtro", async () => {
    const onChange = vi.fn();
    const filtros: FiltrosDaTela = {
      aba: "negocios", atalho: "personalizado", de: "2026-11-01", ate: "2026-11-19", funil: null, atendente: null,
    };
    const { container } = render(
      <Provedores>
        <FiltrosDeDesempenho filtros={filtros} onChange={onChange} funis={[]} podeEscolherAtendente={false} currentUserId="u-1" />
      </Provedores>,
    );
    expect(container.querySelector('input[type="date"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Escolher o período" }));
    const cal = await screen.findByTestId("calendario-do-periodo");
    fireEvent.click(cal.querySelector('[data-dia="2026-11-02"]')!);
    fireEvent.click(cal.querySelector('[data-dia="2026-11-09"]')!);
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ atalho: "personalizado", de: "2026-11-02", ate: "2026-11-09" }),
    );
  });

  it("redesign: o segmentado continua e o personalizado mostra o mesmo campo", () => {
    const filtros: FiltrosDaTela = {
      aba: "negocios", atalho: "personalizado", de: "2026-11-01", ate: "2026-11-19", funil: null, atendente: null,
    };
    const { container } = render(
      <Provedores ligado>
        <FiltrosDeDesempenho filtros={filtros} onChange={vi.fn()} funis={[]} podeEscolherAtendente={false} currentUserId="u-1" />
      </Provedores>,
    );
    expect(container.querySelector('[data-rd-metricas="periodo"]')).not.toBeNull();
    expect(container.querySelector('input[type="date"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Escolher o período" })).toBeTruthy();
  });
});

// ─── (b) URL e rota ──────────────────────────────────────────────────────────

describe("tag na URL e na rota", () => {
  it("normaliza: caixa baixa, sem espaço nas pontas, vazio é sem filtro", () => {
    expect(normalizarTagDoFiltro("  VIP ")).toBe("vip");
    expect(normalizarTagDoFiltro("   ")).toBeNull();
    expect(normalizarTagDoFiltro(null)).toBeNull();
  });

  it("a rota normaliza a tag e recusa acima do teto (422, não corte silencioso)", () => {
    const ok = filtroDaQuery.safeParse({ tag: " Cliente VIP " });
    expect(ok.success && ok.data.tag).toBe("cliente vip");
    const vazia = filtroDaQuery.safeParse({ tag: "  " });
    expect(vazia.success && vazia.data.tag).toBeNull();
    expect(filtroDaQuery.safeParse({ tag: "x".repeat(TAG_MAXIMA) }).success).toBe(true);
    expect(filtroDaQuery.safeParse({ tag: "x".repeat(TAG_MAXIMA + 1) }).success).toBe(false);
  });

  it("URL: lê normalizada, ignora longa demais, ida e volta preserva, padrão não escreve", () => {
    expect(lerFiltrosDaUrl(sp("tag=%20VIP%20")).tag).toBe("vip");
    expect(lerFiltrosDaUrl(sp(`tag=${"x".repeat(TAG_MAXIMA + 1)}`)).tag).toBeUndefined();
    expect(lerFiltrosDaUrl(sp("")).tag).toBeUndefined();
    const f = lerFiltrosDaUrl(sp("aba=origens&tag=cliente%20vip"));
    expect(lerFiltrosDaUrl(sp(filtrosParaUrl(f).slice(1)))).toEqual(f);
    expect(filtrosParaUrl({ ...f, tag: null })).toBe("?aba=origens");
  });

  it("a query da API leva a tag só quando há", () => {
    const com = new URLSearchParams(queryDaApi(lerFiltrosDaUrl(sp("tag=vip"))));
    expect(com.get("tag")).toBe("vip");
    const sem = new URLSearchParams(queryDaApi(lerFiltrosDaUrl(sp(""))));
    expect(sem.has("tag")).toBe(false);
  });

  it("o literal de array da lista põe cada grafia entre aspas (vírgula, aspas, barra e espaço nas pontas)", () => {
    expect(literalDeArrayDoPostgres([" VIP ", "a,b", 'di"z', "c\\d"])).toBe('{" VIP ","a,b","di\\"z","c\\\\d"}');
    expect(literalDeArrayDoPostgres([])).toBe("{}");
  });
});

// ─── (c) a tela ──────────────────────────────────────────────────────────────

const TAGS: TagDoFiltro[] = [
  { chave: "vip", rotulo: "VIP", quantidade: 3 },
  { chave: "indicação", rotulo: "Indicação", quantidade: 1 },
];

describe("FiltrosDeDesempenho — seletor de tag", () => {
  function montar(inicial: Partial<FiltrosDaTela> = {}, aplicavel = true) {
    const onChange = vi.fn();
    function Tela() {
      const [f, setF] = useState<FiltrosDaTela>({
        aba: "negocios", atalho: "30d", de: null, ate: null, funil: null, atendente: null, ...inicial,
      });
      return (
        <FiltrosDeDesempenho
          filtros={f}
          onChange={(n) => {
            onChange(n);
            setF(n);
          }}
          funis={[]}
          podeEscolherAtendente={false}
          currentUserId="u-1"
          tags={TAGS}
          tagAplicavel={aplicavel}
        />
      );
    }
    render(
      <Provedores>
        <Tela />
      </Provedores>,
    );
    return { onChange, user: userEvent.setup({ delay: null }) };
  }

  it("aparece com as tags em uso, aplica a escolhida e limpa por 'Todas as tags'", async () => {
    const { onChange, user } = montar();
    const seletor = screen.getByRole("combobox", { name: "Tag do negócio" });
    expect(seletor.textContent).toContain("Todas as tags");
    await user.click(seletor);
    expect(screen.getByRole("option", { name: "Indicação" })).toBeTruthy();
    await user.click(screen.getByRole("option", { name: "VIP" }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ tag: "vip" }));
    expect(screen.getByRole("combobox", { name: "Tag do negócio" }).textContent).toContain("VIP");

    await user.click(screen.getByRole("combobox", { name: "Tag do negócio" }));
    await user.click(screen.getByRole("option", { name: "Todas as tags" }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ tag: null }));
  });

  it("tag do link que não está entre as opções continua visível", () => {
    montar({ tag: "sumiu" });
    expect(screen.getByRole("combobox", { name: "Tag do negócio" }).textContent).toContain("sumiu");
  });

  it("fora da aba Negócios: desabilitado e, com tag escolhida, avisa que não vale ali", () => {
    montar({ aba: "origens", tag: "vip" }, false);
    const seletor = screen.getByRole("combobox", { name: "Tag do negócio" });
    expect(seletor.hasAttribute("disabled") || seletor.getAttribute("data-disabled") !== null).toBe(true);
    expect(screen.getByTestId("tag-nao-se-aplica").textContent).toBe("A tag vale só para a aba Negócios.");
  });

  it("sem a lista de tags (ex.: painel do Início) o seletor não aparece", () => {
    render(
      <Provedores>
        <FiltrosDeDesempenho
          filtros={{ aba: "negocios", atalho: "30d", de: null, ate: null, funil: null, atendente: null }}
          onChange={vi.fn()}
          funis={[]}
          podeEscolherAtendente={false}
          currentUserId="u-1"
        />
      </Provedores>,
    );
    expect(screen.queryByRole("combobox", { name: "Tag do negócio" })).toBeNull();
  });
});

describe("MetricsClient — a tag vai só para a aba Negócios", () => {
  function simular() {
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url.startsWith("/api/v1/metrics/negocios/lista?")) {
        return { data: { tipo: "criados", pagina: 1, por_pagina: 20, total: 0, negocios: [] } } as never;
      }
      if (url.startsWith("/api/v1/metrics/negocios?")) {
        const c = { quantidade: 0, valor_cents: 0 };
        return {
          data: {
            janela: { from: "2026-11-01T03:00:00.000Z", to: "2026-12-01T03:00:00.000Z" },
            moeda: "BRL",
            fuso: "America/Sao_Paulo",
            fora_da_moeda: 0,
            tag: "vip",
            tags: TAGS,
            cartoes: { criados: c, ganhos: c, perdidos: c, em_aberto: c, carteira: c },
            diario: [],
            etapas: [],
            funis: [],
            movimentacoes: { total: 0, por_etapa: [] },
            atendentes: [],
          },
        } as never;
      }
      throw new Error("fora do teste");
    });
  }
  const chamadas = () => vi.mocked(apiClient.get).mock.calls.map((c) => String(c[0]));

  it("Negócios: cartões e lista levam a tag; o aviso de Perdas e Previsão aparece", async () => {
    simular();
    navegacao.busca = "tag=vip";
    render(
      <Provedores>
        <MetricsClient canCompare={false} currentUserId="u-1" />
      </Provedores>,
    );
    await waitFor(() =>
      expect(chamadas().some((u) => u.startsWith("/api/v1/metrics/negocios/lista?"))).toBe(true),
    );
    const cartoes = chamadas().filter((u) => u.startsWith("/api/v1/metrics/negocios?"));
    const lista = chamadas().filter((u) => u.startsWith("/api/v1/metrics/negocios/lista?"));
    expect(cartoes.length).toBeGreaterThan(0);
    for (const u of [...cartoes, ...lista]) {
      expect(new URL(u, "http://x").searchParams.get("tag")).toBe("vip");
    }
    expect(screen.getByTestId("tag-fora-de-perdas")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Tag do negócio" }).textContent).toContain("VIP"),
    );
  });

  it("Origens: a consulta sai SEM a tag e o seletor avisa que ela não vale ali", async () => {
    simular();
    navegacao.busca = "aba=origens&tag=vip";
    render(
      <Provedores>
        <MetricsClient canCompare={false} currentUserId="u-1" />
      </Provedores>,
    );
    await waitFor(() =>
      expect(chamadas().some((u) => u.startsWith("/api/v1/metrics/origens?"))).toBe(true),
    );
    for (const u of chamadas().filter((x) => x.startsWith("/api/v1/metrics/origens?"))) {
      expect(new URL(u, "http://x").searchParams.has("tag")).toBe(false);
    }
    expect(screen.getByTestId("tag-nao-se-aplica")).toBeTruthy();
  });

  it("escolher outra tag escreve na URL, junto dos outros filtros", async () => {
    simular();
    navegacao.busca = "periodo=7d";
    render(
      <Provedores>
        <MetricsClient canCompare={false} currentUserId="u-1" />
      </Provedores>,
    );
    const user = userEvent.setup({ delay: null });
    const seletor = await screen.findByRole("combobox", { name: "Tag do negócio" });
    await waitFor(() => expect(chamadas().some((u) => u.startsWith("/api/v1/metrics/negocios?"))).toBe(true));
    await user.click(seletor);
    await user.click(await screen.findByRole("option", { name: "Indicação" }));
    expect(navegacao.replace).toHaveBeenLastCalledWith(
      `/app/metrics?periodo=7d&tag=${encodeURIComponent("indicação")}`,
      { scroll: false },
    );
  });
});
