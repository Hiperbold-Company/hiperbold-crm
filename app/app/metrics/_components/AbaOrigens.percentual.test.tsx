import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { AbaOrigens } from "./AbaOrigens";

/** A coluna «Taxa de ganho» segue o separador decimal do idioma da tela. */

const linha = { chave: "google", total: 7, ganhos: 5, perdidos: 2, taxa_de_ganho: 5 / 7, valor_ganho_cents: 0 };

vi.mock("@/hooks/metrics/useDesempenho", () => ({
  useDesempenhoOrigens: () => ({
    isLoading: false,
    isError: false,
    data: {
      data: {
        total: 7,
        moeda: "BRL",
        por_source: [linha],
        por_medium: [],
        por_campaign: [],
        cortado: { source: false, medium: false, campaign: false },
      },
    },
  }),
}));

it.each([
  ["pt-BR", "71,4%"],
  ["en", "71.4%"],
])("em %s a tabela mostra %s", (locale, esperado) => {
  render(
    <IdiomaProvider locale={locale}>
      <AbaOrigens query="" janela={{ from: "2026-12-01T00:00:00.000Z", to: "2026-12-31T00:00:00.000Z" }} />
    </IdiomaProvider>,
  );
  const tabela = screen.getByTestId("desempenho-tabela-origens");
  expect(within(tabela).getByText(esperado)).toBeTruthy();
});
