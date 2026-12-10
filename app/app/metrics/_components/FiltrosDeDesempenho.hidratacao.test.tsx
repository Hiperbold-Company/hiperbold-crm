/**
 * MÉTRICAS NÃO DIVERGE NA HIDRATAÇÃO COM O REDESIGN LIGADO — HTML DO SERVIDOR + `hydrateRoot` DE VERDADE.
 *
 * Com a chave do redesign ligada, a barra de filtros escreve o período em texto
 * (`data-rd-metricas="periodo-texto"`). Esse texto saía de `janelaDosFiltros`
 * (relógio e fuso de QUEM renderiza) formatado por `Intl.DateTimeFormat` sem
 * fuso fixo. O servidor (contêiner em UTC) e o navegador (fuso do usuário)
 * renderizavam textos diferentes sempre que estavam em dias diferentes — e a
 * saída do ICU do Node pode diferir da do navegador no mesmo dia —, e a carga
 * de `/app/metrics` dava erro de hidratação em todas as larguras.
 *
 * Aqui o relógio do "servidor" e o do "navegador" ficam a vários dias de
 * distância (só o `Date` é falsificado), para a divergência aparecer em
 * qualquer fuso e hora de quem roda o teste. O componente é o de produção; a
 * rede e o roteador do Next são dublês.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/team/useTeamMembers", () => ({ useTeamMembers: () => ({ data: { data: [] } }) }));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    // Nunca responde: servidor e cliente ficam no mesmo estado "carregando".
    get: vi.fn(() => new Promise(() => {})),
    post: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/app/metrics",
  useSearchParams: () => new URLSearchParams("periodo=7d"),
}));

import { FiltrosDeDesempenho } from "@/app/app/metrics/_components/FiltrosDeDesempenho";
import { MetricsClient } from "@/app/app/metrics/_components/MetricsClient";
import type { FiltrosDaTela } from "@/lib/metrics/desempenho";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const RELOGIO_DO_SERVIDOR = new Date("2026-12-10T12:00:00Z");
const RELOGIO_DO_NAVEGADOR = new Date("2026-12-14T12:00:00Z");

const FILTROS: FiltrosDaTela = {
  aba: "negocios",
  atalho: "7d",
  de: null,
  ate: null,
  funil: null,
  atendente: null,
  tag: null,
};

beforeAll(() => {
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.scrollIntoView ??= () => undefined;
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function Provedores({ children, qc }: { children: ReactNode; qc: QueryClient }) {
  return (
    <QueryClientProvider client={qc}>
      <ProvedorDoRedesign ligado>{children}</ProvedorDoRedesign>
    </QueryClientProvider>
  );
}

/** Renderiza no "servidor" com um relógio e hidrata no "navegador" com outro. */
async function hidratar(arvore: () => ReactNode) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(RELOGIO_DO_SERVIDOR);
  const html = renderToString(
    <Provedores qc={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{arvore()}</Provedores>,
  );

  vi.setSystemTime(RELOGIO_DO_NAVEGADOR);
  const errosDeHidratacao: unknown[] = [];
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);
  await act(async () => {
    hydrateRoot(
      container,
      <Provedores qc={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{arvore()}</Provedores>,
      { onRecoverableError: (erro) => errosDeHidratacao.push(erro) },
    );
  });
  const divergencias = consoleError.mock.calls.filter((c) => /hydrat/i.test(String(c[0])));
  return { container, errosDeHidratacao, divergencias };
}

/** O texto que o navegador deve mostrar, calculado com o relógio DELE. */
function textoEsperadoNoNavegador(): string {
  const de = new Date(RELOGIO_DO_NAVEGADOR);
  de.setHours(0, 0, 0, 0);
  de.setDate(de.getDate() - 6);
  const ate = new Date(RELOGIO_DO_NAVEGADOR);
  ate.setHours(0, 0, 0, 0);
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium" }).formatRange(de, ate);
}

describe("Métricas com o redesign ligado hidrata sem divergir do relógio do servidor", () => {
  it("barra de filtros: sem erro de hidratação, e o período em texto é o do navegador", async () => {
    const { container, errosDeHidratacao, divergencias } = await hidratar(() => (
      <FiltrosDeDesempenho
        filtros={FILTROS}
        onChange={() => {}}
        funis={[]}
        podeEscolherAtendente={false}
        currentUserId="u1"
      />
    ));
    expect(errosDeHidratacao).toEqual([]);
    expect(divergencias).toEqual([]);
    const texto = container.querySelector('[data-rd-metricas="periodo-texto"]')?.textContent;
    expect(texto).toBe(textoEsperadoNoNavegador());
  });

  it("tela inteira (MetricsClient): nenhum outro nó diverge na hidratação", async () => {
    const { container, errosDeHidratacao, divergencias } = await hidratar(() => (
      <MetricsClient canCompare={false} currentUserId="u1" funis={[]} />
    ));
    expect(errosDeHidratacao).toEqual([]);
    expect(divergencias).toEqual([]);
    expect(container.querySelector('[data-rd-metricas="periodo-texto"]')?.textContent).toBe(
      textoEsperadoNoNavegador(),
    );
  });
});
