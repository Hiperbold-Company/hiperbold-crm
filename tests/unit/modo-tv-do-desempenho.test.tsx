/**
 * MODO TV do Desempenho. O que se prova, com a rede trocada por respostas de rota:
 *  · os números e os períodos são os da tela Desempenho em "Este mês" (as duas telas são
 *    desenhadas com a mesma resposta e comparadas);
 *  · a TV só pede o que a RLS já recorta, declara a empresa da aba, e nada de cliente chega à tela;
 *  · leitura que falha mantém o último dado bom, com a hora; aba oculta não pede nada;
 *  · sessão encerrada, acesso retirado e empresa trocada apagam os números e param a TV;
 *  · enquanto está aberta, nenhum aviso do CRM aparece nem toca nesta aba;
 *  · os estados sem meta, sem venda, carregando e erro; Esc e botão saem.
 */
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import fs from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AbrirModoTv } from "@/app/app/metrics/_components/AbrirModoTv";
import { MetaDoMesPanel } from "@/app/app/metrics/_components/MetaDoMesPanel";
import { MetricsClient } from "@/app/app/metrics/_components/MetricsClient";
import { ModoTvDoDesempenho } from "@/app/app/metrics/_components/ModoTvDoDesempenho";
import type { DesempenhoNegocios } from "@/hooks/metrics/useDesempenho";
import type { MetasDoMes } from "@/hooks/metrics/useMetasDoMes";
import { diaLocalISO } from "@/lib/agenda/fuso";
import { HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { consultasDaTv, INTERVALO_DA_TV_MS } from "@/lib/metrics/modo-tv";
import { emitNotification } from "@/lib/notifications/emit";
import { TRAVA_DA_TV } from "@/lib/notifications/tv-aberta";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const navegar = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }));
const recarregar = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/recarregar-aba", () => ({ recarregarAba: recarregar }));
vi.mock("next/navigation", () => ({
  redirect: (para: string) => {
    throw new Error(`redirect:${para}`);
  },
  useRouter: () => navegar,
  usePathname: () => "/app/metrics",
  useSearchParams: () => new URLSearchParams("periodo=mes"),
}));

// A sessão e o banco do componente de servidor: a fronteira, não o que se mede.
const sessao = vi.hoisted(() => ({ role: "admin", visibilidade: undefined as string | undefined }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ id: "eu", idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ orgId: "org-1", name: "Loja Modelo", role: sessao.role, timezone: "America/New_York", currency: "USD" }),
}));
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => false }));
vi.mock("@/lib/supabase/server", () => {
  const consulta: Record<string, unknown> = { then: (ok: (r: unknown) => void) => ok({ data: [], error: null }) };
  for (const m of ["select", "eq", "order"]) consulta[m] = () => consulta;
  consulta.maybeSingle = async () => ({ data: { settings: { visibility_mode: sessao.visibilidade } }, error: null });
  return { createClient: async () => ({ from: () => consulta }) };
});

const FUSO = Intl.DateTimeFormat().resolvedOptions().timeZone;
const EMPRESA = { orgId: "org-1", nome: "Loja Modelo", fuso: FUSO, moeda: "BRL" };
const ANA = "11111111-1111-4111-8111-111111111111";
const BIA = "22222222-2222-4222-8222-222222222222";
const HOJE = diaLocalISO(new Date(), FUSO);
const limpo = (s: string | null | undefined) => (s ?? "").replace(/\u00a0/g, " ");

function negocios(extra: Partial<DesempenhoNegocios> = {}): DesempenhoNegocios {
  const cartao = (quantidade: number, valor_cents: number) => ({ quantidade, valor_cents });
  return {
    janela: { from: "", to: "" },
    moeda: "BRL",
    fuso: FUSO,
    fora_da_moeda: 0,
    tags: [],
    cartoes: {
      criados: cartao(20, 900_000),
      ganhos: cartao(6, 1_234_567),
      perdidos: cartao(2, 0),
      em_aberto: cartao(9, 0),
      carteira: cartao(30, 0),
    },
    diario: [
      { dia: "2020-01-01", criados: 99, criados_valor_cents: 0, ganhos: 99, ganhos_valor_cents: 99, perdidos: 0, perdidos_valor_cents: 0, em_aberto: 0, em_aberto_valor_cents: 0, movimentacoes: 99 },
      { dia: HOJE, criados: 4, criados_valor_cents: 0, ganhos: 2, ganhos_valor_cents: 34_567, perdidos: 0, perdidos_valor_cents: 0, em_aberto: 0, em_aberto_valor_cents: 0, movimentacoes: 13 },
    ],
    etapas: [],
    funis: [],
    movimentacoes: { total: 13, por_etapa: [] },
    atendentes: [
      { user_id: ANA, name: "Ana Souza", criados: 9, ganhos: 4, perdidos: 1, valor_ganho_cents: 1_000_000, ticket_medio_cents: 250_000 },
      { user_id: BIA, name: "Bia Lima", criados: 5, ganhos: 1, perdidos: 0, valor_ganho_cents: 200_000, ticket_medio_cents: 200_000 },
      { user_id: null, name: null, criados: 6, ganhos: 1, perdidos: 1, valor_ganho_cents: 34_567, ticket_medio_cents: 34_567 },
    ],
    ...extra,
  };
}

const SEM_META = {
  window: { from: "", to: "" },
  periodo: `${HOJE.slice(0, 7)}-01`,
  indicador: "vendas_ganhas",
  metas: [],
  valores_do_periodo: null,
  meta_receita: null,
  metas_receita_vendedores: [],
  motivo: "sem_meta",
  explicacao: null,
} as unknown as MetasDoMes;

const COM_META: MetasDoMes = {
  ...SEM_META,
  motivo: null,
  meta_receita: { alvo_cents: 2_000_000, realizado_cents: 1_234_567, percentual: 62, falta_cents: 765_433, atingida: false, moeda: "BRL", parcial: false },
  metas: [
    { id: "m-emp", escopo: "empresa", pipeline_id: null, pipeline_nome: null, projecao: 9, alvo: 10, realizado: 6, percentual: 60, falta: 4, atingida: false },
    { id: "m-bia", escopo: "vendedor", pipeline_id: null, pipeline_nome: null, vendedor_id: BIA, vendedor_nome: "Bia Lima", projecao: 2, alvo: 4, realizado: 1, percentual: 25, falta: 3, atingida: false },
  ],
};

let resposta: { metas: unknown; negocios: unknown; status: number };
let pedidos: Array<{ url: string; org: string | null }>;

const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  resposta = { metas: COM_META, negocios: negocios(), status: 200 };
  pedidos = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    pedidos.push({ url, org: new Headers(init?.headers).get(HEADER_ORG_DA_ABA) });
    const rota = new URL(url, "http://x").pathname;
    const corpo = rota === "/api/v1/metrics/metas" ? resposta.metas : rota === "/api/v1/metrics/negocios" ? resposta.negocios : null;
    if (corpo === null) return json({ error: { code: "internal_error", message: "x" } }, 500);
    if (resposta.status !== 200) return json({ error: { code: "x", message: "x" } }, resposta.status);
    return json({ data: corpo });
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
  vi.clearAllMocks();
});

const novoCache = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
function desenhar(no: ReactNode, locale: "pt-BR" | "en" = "pt-BR", qc = novoCache()) {
  return render(
    <QueryClientProvider client={qc}>
      <IdiomaProvider locale={locale}>{no}</IdiomaProvider>
    </QueryClientProvider>,
  );
}
const tv = (props: Partial<Parameters<typeof ModoTvDoDesempenho>[0]> = {}, locale?: "pt-BR" | "en") =>
  desenhar(<ModoTvDoDesempenho empresa={EMPRESA} veAEquipe {...props} />, locale);

const linha = (id: string) => limpo(document.querySelector(`[data-tv-vendedor="${id}"]`)?.textContent);
const cartao = (c: string) => limpo(document.querySelector(`[data-hoje="${c}"] dd`)?.textContent);

describe("os números são os do Desempenho", () => {
  it("pede os mesmos períodos que a tela em «Este mês» e sem filtro nenhum", async () => {
    desenhar(<MetricsClient canCompare currentUserId="eu" />);
    await waitFor(() => expect(pedidos.length).toBeGreaterThan(1));
    const daTela = (rota: string) =>
      Object.fromEntries(new URL(pedidos.find((p) => p.url.startsWith(`/api/v1/metrics/${rota}?`))!.url, "http://x").searchParams);
    const esperado = { metas: daTela("metas"), negocios: daTela("negocios") };
    cleanup();
    pedidos = [];
    tv();
    await screen.findByText("Ana Souza");
    expect(pedidos).toHaveLength(2);
    expect({ metas: daTela("metas"), negocios: daTela("negocios") }).toEqual(esperado);
  });

  it("ranking e hoje escrevem os mesmos valores da tela; venda sem dono não disputa posição", async () => {
    desenhar(<MetricsClient canCompare currentUserId="eu" />);
    const naTela = await waitFor(() => {
      const l = screen.getAllByRole("row").find((r) => r.textContent?.includes("Ana Souza"));
      if (!l) throw new Error("sem ranking");
      return within(l).getAllByRole("cell").map((c) => limpo(c.textContent));
    });
    cleanup();
    tv();
    await screen.findByText("Ana Souza");
    // colunas: atendente, criados, ganhos, ticket, total
    expect(linha(ANA)).toContain(`${naTela[2]} vendas`);
    expect(limpo(document.querySelector(`[data-tv-vendedor="${ANA}"] [data-tv-valor]`)?.textContent)).toBe(naTela[4]);
    expect(linha(BIA)).toContain("1 venda ");
    expect(linha(BIA)).toContain("25% da meta");
    expect(document.querySelectorAll("[data-tv-vendedor]")).toHaveLength(2);
    expect(limpo(screen.getByTestId("tv-ranking").textContent)).toContain("Sem responsável: 1 venda, R$ 345,67");
    expect([cartao("vendas"), cartao("valor"), cartao("criados"), cartao("movimentacoes")]).toEqual(["2", "R$ 345,67", "4", "13"]);
  });

  it("a meta escreve o mesmo realizado, alvo, falta e percentual do painel «Meta do mês»", async () => {
    // O painel do redesign é o que desenha a meta de receita da empresa em barra.
    const { container } = desenhar(
      <ProvedorDoRedesign ligado>
        <MetaDoMesPanel estado="ok" periodo={COM_META.periodo} metas={COM_META.metas} podeConfigurar metaReceita={COM_META.meta_receita} />
      </ProvedorDoRedesign>,
    );
    const PARTES = ["realizado", "alvo", "falta", "percentual"];
    const doPainel = {
      receita: PARTES.map((p) => limpo(container.querySelector(`[data-meta-receita="${p}"]`)?.textContent)),
      vendas: PARTES.map((p) => limpo(container.querySelector(`[data-meta="${p}"]`)?.textContent)),
    };
    cleanup();
    desenhar(
      <ProvedorDoRedesign ligado>
        <ModoTvDoDesempenho empresa={EMPRESA} veAEquipe />
      </ProvedorDoRedesign>,
    );
    await screen.findByText("Ana Souza");
    const daTv = (chave: string) =>
      PARTES.map((p) => limpo(document.querySelector(`[data-tv-meta="${chave}"] [data-tv-meta-parte="${p}"]`)?.textContent));
    expect(doPainel.receita[0]).toBe("R$ 12.345,67");
    expect({ receita: daTv("receita-empresa"), vendas: daTv("m-emp") }).toEqual(doPainel);
  });

  it("os períodos saem do fuso da empresa, na virada do mês e do ano", () => {
    // 1º de janeiro 02h em UTC ainda é 31 de dezembro em Nova York.
    const { metas, negocios: n } = consultasDaTv(new Date("2027-01-01T02:00:00Z"), "America/New_York");
    expect(Object.fromEntries(new URLSearchParams(metas))).toEqual({
      from: "2026-12-01T00:00:00-05:00",
      to: "2027-01-01T00:00:00-05:00",
    });
    expect(Object.fromEntries(new URLSearchParams(n))).toEqual({
      from: "2026-12-01T05:00:00.000Z",
      to: "2027-01-01T05:00:00.000Z",
    });
    // Fuso adiantado: o MÊS no texto é o da empresa, que é o que a rota de metas lê.
    expect(new URLSearchParams(consultasDaTv(new Date("2026-12-31T20:00:00Z"), "Asia/Tokyo").metas).get("from")).toBe(
      "2027-01-01T00:00:00+09:00",
    );
  });

  it("empresa em dólar e em inglês: textos em inglês e o zero em dólar, não em real", async () => {
    const vazio = { quantidade: 0, valor_cents: 0 };
    resposta.negocios = negocios({
      atendentes: [],
      diario: [],
      cartoes: { criados: vazio, ganhos: vazio, perdidos: vazio, em_aberto: vazio, carteira: vazio },
    });
    tv({ empresa: { ...EMPRESA, moeda: "USD" } }, "en");
    await screen.findByText("No sales this month yet.");
    expect(cartao("valor")).toMatch(/0[.,]00/);
    expect(cartao("valor")).toContain("$");
    expect(cartao("valor")).not.toContain("R$");
  });
});

describe("quem vê o quê", () => {
  it("só lê as duas rotas do Desempenho, sem pedir pessoa nenhuma e declarando a empresa da aba", async () => {
    tv();
    await screen.findByText("Ana Souza");
    expect(pedidos.map((p) => new URL(p.url, "http://x").pathname).sort()).toEqual(["/api/v1/metrics/metas", "/api/v1/metrics/negocios"]);
    for (const p of pedidos) {
      expect(p.org).toBe("org-1");
      expect([...new URL(p.url, "http://x").searchParams.keys()].sort()).toEqual(["from", "to"]);
    }
  });

  it("atendente restrito: a TV mostra só a linha que a RLS devolveu, a meta dele, e diz isso", async () => {
    resposta.negocios = negocios({ atendentes: [negocios().atendentes[1]!] });
    resposta.metas = { ...COM_META, meta_receita: null, metas: [COM_META.metas[1]] };
    tv({ veAEquipe: false });
    // O nome dele aparece no ranking e na meta individual.
    expect(await screen.findAllByText(/Bia Lima/)).toHaveLength(2);
    expect(document.querySelectorAll("[data-tv-vendedor]")).toHaveLength(1);
    expect(document.body.textContent).not.toContain("Ana Souza");
    expect(screen.getByTestId("tv-so-o-que-ve")).toBeTruthy();
  });

  it("meta de receita da empresa: só onde o Desempenho a mostra, que é o novo visual", async () => {
    tv();
    await screen.findByText("Ana Souza");
    expect(document.querySelector('[data-tv-meta="m-emp"]')).not.toBeNull();
    expect(document.querySelector('[data-tv-meta="receita-empresa"]')).toBeNull();
    cleanup();
    // Só ela cadastrada, no visual clássico: não diz que falta cadastrar.
    resposta.metas = { ...COM_META, metas: [], motivo: "sem_meta" };
    tv();
    await screen.findByText("Nenhuma meta para mostrar aqui.");
  });

  it.each([false, true])("atendente restrito (novo visual: %s) não vê a meta da empresa contra o realizado só dele", async (v2) => {
    // A rota devolve a ele as metas da empresa, com o realizado que a RLS recortou.
    desenhar(
      <ProvedorDoRedesign ligado={v2}>
        <ModoTvDoDesempenho empresa={EMPRESA} veAEquipe={false} />
      </ProvedorDoRedesign>,
    );
    await screen.findByText("Ana Souza");
    expect([...document.querySelectorAll("[data-tv-meta]")].map((e) => e.getAttribute("data-tv-meta"))).toEqual(["m-bia"]);
  });

  it("nada de cliente na tela, mesmo que a resposta traga; os avisos do canto somem", async () => {
    const comCliente = { contato: "Carlos Cliente", telefone: "+5535999990000", titulo: "Reforma do Carlos" };
    resposta.negocios = {
      ...negocios(),
      ...comCliente,
      negocios: [comCliente],
      atendentes: negocios().atendentes.map((a) => ({ ...a, ...comCliente })),
    };
    tv();
    await screen.findByText("Ana Souza");
    expect(document.body.innerHTML).not.toMatch(/Carlos|99999/);
    expect(document.querySelector("[data-modo-tv]")).not.toBeNull();
    const css = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
    expect(css).toMatch(/body:has\(\[data-modo-tv\]\) \[data-sonner-toaster\] \{\s*display: none !important;/);
  });
});

describe("a porta", () => {
  type No = { type?: unknown; props?: Record<string, unknown> } | No[] | string | null | undefined | boolean;
  const achar = (no: No, tipo: unknown): boolean =>
    Array.isArray(no)
      ? no.some((x) => achar(x, tipo))
      : !!no && typeof no === "object" && (no.type === tipo || achar(no.props?.children as No, tipo));
  const abrir = async (role: string, modo?: string, empresa: string | null = "org-1") => {
    sessao.role = role;
    const { default: MetricsPage } = await import("@/app/app/metrics/page");
    return (await MetricsPage({ searchParams: Promise.resolve(modo ? { modo, ...(empresa === null ? {} : { empresa }) } : {}) })) as unknown as {
      type: unknown;
      props: Record<string, unknown>;
    };
  };

  it("botão no Desempenho e modo TV para quem a rota atende; o leitor, que a rota recusa, não tem nenhum dos dois", async () => {
    for (const role of ["agent", "manager", "admin"]) {
      expect(achar(await abrir(role), AbrirModoTv)).toBe(true);
      const tela = await abrir(role, "tv");
      expect(tela.type).toBe(ModoTvDoDesempenho);
      expect(tela.props).toEqual({
        empresa: { orgId: "org-1", nome: "Loja Modelo", fuso: "America/New_York", moeda: "USD" },
        abertaParaOutraEmpresa: false,
        veAEquipe: role !== "agent",
      });
    }
    expect(achar(await abrir("viewer"), AbrirModoTv)).toBe(false);
    expect((await abrir("viewer", "tv")).type).not.toBe(ModoTvDoDesempenho);
  });

  it("atendente de empresa sem restrição vê a equipe; nos outros modos, e sem resposta, não", async () => {
    for (const [modo, ve] of [["all", true], ["own", false], ["own_and_unassigned", false], [undefined, false]] as const) {
      sessao.visibilidade = modo;
      expect((await abrir("agent", "tv")).props.veAEquipe).toBe(ve);
    }
    sessao.visibilidade = undefined;
  });

  it("a empresa do endereço só é comparada com a da sessão: divergiu, a TV não lê nada e diz qual é a ativa", async () => {
    const tela = await abrir("admin", "tv", "org-2");
    expect(tela.props).toMatchObject({ empresa: { orgId: "org-1" }, abertaParaOutraEmpresa: true });
    await expect(abrir("admin", "tv", null)).rejects.toThrow("redirect:/app/metrics?modo=tv&empresa=org-1");

    tv({ abertaParaOutraEmpresa: true });
    const aviso = await screen.findByTestId("tv-bloqueada");
    expect(aviso.textContent).toContain("A empresa ativa agora é Loja Modelo.");
    expect(within(aviso).getByRole("link").getAttribute("href")).toBe("/app/metrics?modo=tv&empresa=org-1");
    expect(document.querySelector("[data-hoje], [data-tv-meta], [data-tv-vendedor]")).toBeNull();
    expect(pedidos).toHaveLength(0);
  });

  it("o botão leva ao modo TV, com a empresa no endereço", () => {
    desenhar(<AbrirModoTv orgId="org-1" />);
    expect(screen.getByRole("link", { name: "Modo TV" }).getAttribute("href")).toBe("/app/metrics?modo=tv&empresa=org-1");
  });
});

describe("atualização", () => {
  const passar = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  it("lê de novo a cada minuto; a leitura que falha mantém os números e diz de que hora são", async () => {
    vi.useFakeTimers();
    tv();
    await passar(50);
    expect(cartao("vendas")).toBe("2");
    expect(screen.queryByTestId("tv-parada")).toBeNull();
    const hora = screen.getByTestId("tv-atualizado").textContent!.match(/\d{2}:\d{2}/)![0];

    resposta.status = 500;
    await passar(INTERVALO_DA_TV_MS + 50);
    expect(pedidos).toHaveLength(4);
    expect(cartao("vendas")).toBe("2");
    expect(linha(ANA)).toContain("R$ 10.000,00");
    expect(screen.getByTestId("tv-parada").textContent).toContain(hora);

    resposta = { metas: COM_META, negocios: negocios({ diario: [{ ...negocios().diario[1]!, ganhos: 3 }] }), status: 200 };
    await passar(INTERVALO_DA_TV_MS + 50);
    expect(cartao("vendas")).toBe("3");
    expect(screen.queryByTestId("tv-parada")).toBeNull();
  });

  it.each([
    [401, "sessao", "Sua sessão expirou"],
    [403, "acesso", "não tem mais acesso"],
    [409, "empresa", "mudou em outra aba"],
  ])("recusa %i: apaga os números da tela e do cache, para de pedir e diz o que houve", async (status, motivo, frase) => {
    vi.useFakeTimers();
    const qc = novoCache();
    desenhar(<ModoTvDoDesempenho empresa={EMPRESA} veAEquipe />, "pt-BR", qc);
    await passar(50);
    expect(cartao("vendas")).toBe("2");
    resposta.status = status;
    await passar(INTERVALO_DA_TV_MS + 50);
    const aviso = screen.getByTestId("tv-bloqueada");
    expect(aviso.getAttribute("data-motivo")).toBe(motivo);
    expect(aviso.textContent).toContain(frase);
    expect(document.body.textContent).not.toMatch(/Ana Souza|R\$/);
    expect(screen.queryByTestId("tv-atualizado")).toBeNull();
    expect(qc.getQueryCache().getAll().filter((q) => q.state.data !== undefined)).toEqual([]);

    // Nem o intervalo nem a volta à aba pedem de novo, mesmo com o servidor respondendo.
    const antes = pedidos.length;
    resposta.status = 200;
    await passar(INTERVALO_DA_TV_MS * 3);
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await passar(50);
    expect(pedidos).toHaveLength(antes);
    fireEvent.click(within(aviso).getByRole("button", { name: "Recarregar" }));
    expect(recarregar).toHaveBeenCalledTimes(1);
  });

  it.each([429, 503])("resposta %i: mantém os números e tenta uma vez só por rodada", async (status) => {
    vi.useFakeTimers();
    tv();
    await passar(50);
    resposta.status = status;
    await passar(INTERVALO_DA_TV_MS + 30_000);
    expect(pedidos).toHaveLength(4); // duas rodadas, duas rotas
    expect(cartao("vendas")).toBe("2");
    expect(screen.getByTestId("tv-parada")).toBeTruthy();
    expect(screen.queryByTestId("tv-bloqueada")).toBeNull();
  });

  it("aba oculta não pede nada; ao voltar, uma leitura só", async () => {
    vi.useFakeTimers();
    tv();
    await passar(50);
    expect(pedidos).toHaveLength(2);
    act(() => focusManager.setFocused(false));
    await passar(INTERVALO_DA_TV_MS * 10);
    expect(pedidos).toHaveLength(2);
    act(() => focusManager.setFocused(true));
    await passar(50);
    expect(pedidos).toHaveLength(4);
  });

  it("servidor que não responde: não empilha pedido, e a TV avisa que parou", async () => {
    vi.useFakeTimers();
    tv();
    await passar(50);
    const normal = globalThis.fetch;
    let emAberto = 0;
    let pico = 0;
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      emAberto += 1;
      pico = Math.max(pico, emAberto);
      return new Promise((_ok, falha) =>
        init.signal!.addEventListener("abort", () => {
          emAberto -= 1;
          falha(init.signal!.reason);
        }),
      );
    });
    await passar(INTERVALO_DA_TV_MS * 4);
    expect(pico).toBe(2); // uma por rota
    expect(screen.getByTestId("tv-parada")).toBeTruthy();
    expect(cartao("vendas")).toBe("2");
    vi.stubGlobal("fetch", normal);
  });
});

describe("estados e saída", () => {
  it("carregando, e depois sem meta e sem venda: explica, sem zero de meta nem ranking vazio mudo", async () => {
    resposta = { metas: SEM_META, negocios: negocios({ atendentes: [], diario: [] }), status: 200 };
    tv();
    expect(within(screen.getByTestId("tv-metas")).getByLabelText("Carregando a meta do mês")).toBeTruthy();
    await screen.findByText("Nenhuma meta cadastrada para este mês.");
    expect(screen.getByText("Nenhuma venda neste mês ainda.")).toBeTruthy();
    expect(document.querySelector("[data-tv-meta]")).toBeNull();
    expect(cartao("vendas")).toBe("0");
  });

  it("falha antes do primeiro dado: diz que é falha, não «sem meta» nem «sem venda»", async () => {
    resposta.status = 500;
    tv();
    await screen.findByText(/falha de leitura/);
    await screen.findByText(/Não consegui carregar o ranking/);
    expect(document.body.textContent).not.toContain("Nenhuma");
    expect(document.querySelector("[data-hoje]")).toBeNull();
  });

  it("lista maior que a TV: mostra o começo e diz quantos ficaram de fora", async () => {
    const id = (i: number) => `${i}3333333-3333-4333-8333-333333333333`;
    resposta.negocios = negocios({
      atendentes: Array.from({ length: 8 }, (_, i) => ({ ...negocios().atendentes[0]!, user_id: id(i), name: `Pessoa ${i}` })),
    });
    resposta.metas = {
      ...COM_META,
      metas: Array.from({ length: 5 }, (_, i) => ({ ...COM_META.metas[0]!, id: `f${i}`, escopo: "funil", pipeline_id: `f${i}`, pipeline_nome: `Funil ${i}` })),
    };
    tv();
    await screen.findByText("Pessoa 0");
    expect(document.querySelectorAll("[data-tv-vendedor]")).toHaveLength(5);
    expect(screen.getByTestId("tv-ranking").textContent).toContain("+3 vendedores com venda");
    expect(document.querySelectorAll("[data-tv-meta]")).toHaveLength(3);
    expect(screen.getByTestId("tv-mais-metas").textContent).toBe("+2 metas no Desempenho");
  });

  it("uma leitura falha e a outra não: cada painel fala por si", async () => {
    resposta.metas = null;
    tv();
    await screen.findByText("Ana Souza");
    await screen.findByText(/falha de leitura/);
    expect(cartao("vendas")).toBe("2");
  });

  it("sai com Esc, com o botão e ao deixar a tela cheia do navegador", async () => {
    tv();
    await screen.findByText("Ana Souza");
    fireEvent.click(screen.getByRole("button", { name: /Sair/ }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(navegar.replace.mock.calls).toEqual([["/app/metrics"], ["/app/metrics"]]);

    const emTelaCheia = (el: Element | null) => {
      Object.defineProperty(document, "fullscreenElement", { configurable: true, value: el });
      fireEvent(document, new Event("fullscreenchange"));
    };
    emTelaCheia(screen.getByTestId("modo-tv"));
    expect(navegar.replace).toHaveBeenCalledTimes(2);
    emTelaCheia(null);
    expect(navegar.replace).toHaveBeenCalledTimes(3);
  });
});

describe("os avisos do CRM com a TV aberta", () => {
  it("não saem na bandeja nem tocam nesta aba, e voltam ao sair", async () => {
    const aviso = vi.fn();
    const som = vi.fn();
    vi.stubGlobal("Notification", Object.assign(function (titulo: string) { aviso(titulo); }, { permission: "granted" }));
    vi.stubGlobal("AudioContext", function () { som(); });
    window.localStorage.setItem("alerts.enabled", "1");
    const chega = () => emitNotification({ kind: "message_inbound", title: "Carlos Cliente", body: "oi", force: true });
    const { unmount } = tv();
    await screen.findByText("Ana Souza");
    chega();
    expect(aviso).not.toHaveBeenCalled();
    expect(som).not.toHaveBeenCalled();
    unmount();
    chega();
    expect(aviso).toHaveBeenCalledWith("Carlos Cliente");
    window.localStorage.clear();
  });

  it("segura a trava que as outras abas e o service worker leem, e a solta ao sair", async () => {
    let solta = false;
    const request = vi.fn(async (_nome: string, _o: unknown, fn: () => Promise<void>) => {
      await fn();
      solta = true;
    });
    vi.stubGlobal("navigator", Object.create(window.navigator, { locks: { value: { request } } }));
    const { unmount } = tv();
    await screen.findByText("Ana Souza");
    expect(request.mock.calls[0]?.[0]).toBe(TRAVA_DA_TV);
    expect(solta).toBe(false);
    unmount();
    await waitFor(() => expect(solta).toBe(true));
    expect(fs.readFileSync(path.join(process.cwd(), "public/notify-sw.js"), "utf8")).toContain(`"${TRAVA_DA_TV}"`);
  });
});
