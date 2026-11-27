/**
 * FATURAMENTO NA ONDA 7 — protótipo v49 (Faturamento.dc.html): seletor
 * segmentado de período (Este mês / Mês passado / Trimestre / Ano) e KPIs
 * Faturado, Comandas finalizadas e Ticket médio com valor grande. Desligado,
 * a tela de sempre. NÃO prova a aparência: jsdom não pinta.
 *
 * Falta dado (ficam de fora): filtros Funis/Atendentes, variação vs. período
 * anterior, "Previsto", gráfico mês a mês com meta e "Exportar".
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { Faturamento, intervaloRapido } from "@/app/app/faturamento/_client";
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
    if (url.startsWith("/api/v1/reports/financeiro")) return { data: RELATORIO };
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
    // Sem dado: nada de previsto nem exportação inventados.
    expect(screen.queryByText("Previsto")).toBeNull();
    expect(screen.queryByText("Exportar")).toBeNull();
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
