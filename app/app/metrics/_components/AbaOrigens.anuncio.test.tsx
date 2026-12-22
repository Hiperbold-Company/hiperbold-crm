import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import type { LinhaDeAnuncio } from "@/hooks/metrics/useDesempenho";
import { AbaOrigens } from "./AbaOrigens";

/** A dimensão "Anúncio" (216): nome e não id, campanha embaixo, vazio que explica. */

const base = { ganhos: 1, perdidos: 0, abertos: 0, total: 2, taxa_de_ganho: 0.5, valor_ganho_cents: 30_000 };
const CHEIO: LinhaDeAnuncio[] = [
  { ...base, chave: "120200000000000111", anuncio_id: "120200000000000111", nome: "Vídeo do clareamento", campanha: "Dezembro" },
  { ...base, chave: "120200000000000222", anuncio_id: "120200000000000222", nome: null, campanha: null, valor_ganho_cents: 0 },
  { ...base, chave: null, anuncio_id: null, nome: null, campanha: null },
];
let anuncios: LinhaDeAnuncio[] = [];
let admin = false;

vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermissionSeHouverSessao: () => admin }));
vi.mock("@/hooks/metrics/useDesempenho", () => ({
  useDesempenhoOrigens: () => ({
    isLoading: false,
    isError: false,
    data: {
      data: {
        total: 4,
        moeda: "BRL",
        por_source: [],
        por_medium: [],
        por_campaign: [],
        por_anuncio: anuncios,
        cortado: { source: false, medium: false, campaign: false, ad: true },
      },
    },
  }),
}));

function abrir() {
  render(
    <IdiomaProvider locale="pt-BR">
      <AbaOrigens query="" janela={{ from: "2026-12-01T00:00:00.000Z", to: "2026-12-31T00:00:00.000Z" }} />
    </IdiomaProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Anúncio" }));
}

beforeEach(() => {
  anuncios = CHEIO;
  admin = false;
});

it("mostra o nome com a campanha embaixo, o id só quando não há nome, e o corte", () => {
  abrir();
  const linhas = within(screen.getByTestId("desempenho-tabela-anuncios")).getAllByRole("row").slice(1);
  expect(linhas[0]!.textContent).toContain("Vídeo do clareamentoDezembro");
  expect(linhas[0]!.textContent).not.toContain("120200000000000111");
  expect(linhas[0]!.textContent!.replace(/\u00a0/g, " ")).toContain("R$ 300,00");
  expect(linhas[1]!.textContent).toContain("120200000000000222");
  expect(linhas[2]!.textContent).toContain("(sem anúncio)");
  expect(screen.getByText("Mostrando os 50 anúncios com mais valor ganho")).toBeTruthy();
});

it("sem nenhum anúncio explica o motivo; o link de Conversões é só de quem abre a tela", () => {
  anuncios = [CHEIO[2]!];
  abrir();
  expect(screen.getByText("Nenhum negócio veio de anúncio neste período.")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Ver Conversões" })).toBeNull();
});

it("o administrador vê o link", () => {
  anuncios = [];
  admin = true;
  abrir();
  expect(screen.getByRole("link", { name: "Ver Conversões" }).getAttribute("href")).toBe("/app/settings/conversoes");
});
