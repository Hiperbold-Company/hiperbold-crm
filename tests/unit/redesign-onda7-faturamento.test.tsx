/**
 * FATURAMENTO NA ONDA 7 — protótipo v49 (Faturamento.dc.html): seletor
 * segmentado de período (Este mês / Mês passado / Trimestre / Ano) e KPIs
 * Faturado, Comandas finalizadas e Ticket médio com valor grande. Desligado,
 * a tela de sempre. NÃO prova a aparência: jsdom não pinta.
 *
 * Fase 1a: variação contra o período anterior (▲/▼, "—" sem base), KPI
 * "Previsto" e o botão "Exportar". Seguem de fora: filtros Funil/Atendente (o
 * relatório vem de comandas, que não têm funil) e o gráfico mês a mês com meta.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { Faturamento, intervaloRapido, primeiroDoMes } from "@/app/app/faturamento/_client";
import { apiClient } from "@/lib/api/client";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const RELATORIO = {
  de: "2026-11-01",
  ate: "2026-11-17",
  entradas_cents: 15000,
  saidas_cents: 3000,
  saldo_cents: 12000,
  comandas_finalizadas: 2,
  comandas_estornadas: 0,
  faturado_cents: 15000,
  ticket_medio_cents: 7500,
  por_forma: [],
  por_profissional: [],
  por_servico: [],
  por_cliente: [],
};

// O período anterior: faturou 10000 (o atual, 15000, subiu 50%) e NÃO teve comanda
// (então a variação de "Comandas finalizadas" não tem base e sai "—", não 100%).
const ANTERIOR = { ...RELATORIO, faturado_cents: 10000, comandas_finalizadas: 0, ticket_medio_cents: 0 };

const PREVISTO = { totais: [{ moeda: "BRL", ponderado_cents: 4200, bruto_cents: 10000, n: 3 }], parcial: false };

function montar(ligado: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const miolo = (
    <QueryClientProvider client={qc}>
      <Faturamento podeLancar={false} moedaDaOrg="BRL" />
    </QueryClientProvider>
  );
  return render(ligado ? <ProvedorDoRedesign ligado>{miolo}</ProvedorDoRedesign> : miolo);
}

beforeEach(() => {
  vi.mocked(apiClient.get).mockReset();
  vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
    if (url.startsWith("/api/v1/reports/financeiro/previsto")) return { data: PREVISTO };
    if (url.startsWith("/api/v1/reports/financeiro")) {
      return { data: url.includes(`de=${primeiroDoMes()}&`) ? RELATORIO : ANTERIOR };
    }
    return { data: [] };
  });
});
afterEach(() => cleanup());

describe("Faturamento — onda 7", () => {
  it("desligado: a tela de sempre, sem seletor nem KPIs do v49", async () => {
    const { container } = montar(false);
    await screen.findByTestId("resumo-de-comandas");
    expect(container.querySelector("[data-rd-faturamento]")).toBeNull();
    expect(screen.queryByText("Mês passado")).toBeNull();
    expect(screen.getByTestId("periodo-de")).toBeTruthy();
    // O cartão antigo "Ticket médio" segue na segunda fileira.
    expect(screen.getAllByText("Ticket médio")).toHaveLength(1);
  });

  it("ligado: seletor de período e os três KPIs do protótipo, com os números do relatório", async () => {
    const { container } = montar(true);
    await screen.findByTestId("resumo-de-comandas");
    for (const r of ["Este mês", "Mês passado", "Trimestre", "Ano"]) {
      expect(screen.getByRole("button", { name: r })).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "Este mês" }).getAttribute("aria-pressed")).toBe("true");
    const kpis = container.querySelector('[data-rd-faturamento="kpis"]')!;
    const texto = (kpis.textContent ?? "").replace(/[  ]/g, " ");
    expect(texto).toContain("Faturado");
    expect(texto).toContain("R$ 150,00");
    expect(texto).toContain("Comandas finalizadas");
    expect(texto).toContain("2");
    expect(texto).toContain("R$ 75,00");
    // Não perde função: Entrou/Saiu/Saldo e as datas seguem na tela.
    expect(screen.getByText("Entrou")).toBeTruthy();
    expect(screen.getByTestId("periodo-de")).toBeTruthy();
    // As datas ficam compactas (marca própria) e o cartão antigo "Ticket médio" não duplica o KPI novo.
    expect(container.querySelector('[data-rd-faturamento="datas"]')).not.toBeNull();
    expect(screen.getAllByText("Ticket médio")).toHaveLength(1);
    expect(kpis.textContent).toContain("Ticket médio");
  });

  it("ligado: variação contra o período anterior; sem base mostra \"—\" e nunca 100%", async () => {
    const { container } = montar(true);
    await screen.findByTestId("resumo-de-comandas");
    await waitFor(() => {
      const v = [...container.querySelectorAll('[data-rd-faturamento="kpi-variacao"]')].map(
        (e) => (e.textContent ?? "").replace(/[  ]/g, " "),
      );
      // Faturado: 15000 contra 10000 = +50%. Comandas e ticket: anterior zerado = "—".
      expect(v[0]).toContain("50");
      expect(v[0]).toContain("vs. período anterior");
      expect(v[1]).toBe("—");
      expect(v[2]).toBe("—");
      // Previsto não tem período anterior.
      expect(v[3]).toBe("—");
    });
    expect(container.textContent).not.toContain("100%");
  });

  it("ligado: KPI Previsto com o valor ponderado e o botão Exportar com o período da tela", async () => {
    const { container } = montar(true);
    await screen.findByTestId("resumo-de-comandas");
    await waitFor(() => expect((container.textContent ?? "").replace(/[  ]/g, " ")).toContain("R$ 42,00"));
    expect(screen.getByText("Previsto")).toBeTruthy();
    const link = screen.getByText("Exportar").closest("a")!;
    const href = link.getAttribute("href")!;
    expect(href).toContain("/api/v1/reports/financeiro/exportar?");
    expect(href).toContain(`de=${primeiroDoMes()}`);
    // A organização nunca viaja na URL: ela sai da sessão.
    expect(href).not.toContain("organization");
  });

  it("desligado: nenhuma requisição nova (nem previsto, nem período anterior) e sem botão Exportar", async () => {
    montar(false);
    await screen.findByTestId("resumo-de-comandas");
    expect(screen.queryByText("Exportar")).toBeNull();
    const urls = vi.mocked(apiClient.get).mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes("/previsto"))).toBe(false);
    expect(urls.filter((u) => u.startsWith("/api/v1/reports/financeiro"))).toHaveLength(1);
  });

  it("ligado: série mensal que não veio (sem `meses`) mostra o estado vazio e não derruba a tela", async () => {
    montar(true);
    await screen.findByTestId("resumo-de-comandas");
    expect((await screen.findByTestId("receita-mensal-vazia")).textContent).toBe("—");
  });

  it("ligado: Mês passado pede o relatório do mês anterior", async () => {
    montar(true);
    await screen.findByTestId("resumo-de-comandas");
    fireEvent.click(screen.getByRole("button", { name: "Mês passado" }));
    const hoje = new Date();
    const dia = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}-${String(hoje.getDate()).padStart(2, "0")}`;
    const alvo = intervaloRapido("passado", dia);
    await waitFor(() =>
      expect(
        vi
          .mocked(apiClient.get)
          .mock.calls.some(([u]) => String(u).includes(`de=${alvo.de}&ate=${alvo.ate}`)),
      ).toBe(true),
    );
  });

  it("intervaloRapido: janeiro volta a dezembro, trimestre e ano começam no dia 1º", () => {
    expect(intervaloRapido("passado", "2026-01-15")).toEqual({ de: "2025-12-01", ate: "2025-12-31" });
    expect(intervaloRapido("passado", "2026-03-10")).toEqual({ de: "2026-02-01", ate: "2026-02-28" });
    expect(intervaloRapido("trimestre", "2026-11-17")).toEqual({ de: "2026-10-01", ate: "2026-11-17" });
    expect(intervaloRapido("ano", "2026-11-17")).toEqual({ de: "2026-01-01", ate: "2026-11-17" });
    expect(intervaloRapido("mes", "2026-11-17")).toEqual({ de: "2026-11-01", ate: "2026-11-17" });
  });
});
