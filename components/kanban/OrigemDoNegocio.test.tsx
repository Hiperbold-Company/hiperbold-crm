// components/kanban/OrigemDoNegocio.test.tsx
/**
 * O bloco "Origem" do dossiê nos três estados: completo, só UTMs e vazio.
 * O conteúdo (`BlocoDeOrigem`) recebe a origem já montada — a regra é testada
 * em `tests/unit/bloco-de-origem-do-negocio.test.ts`; aqui, o que a tela mostra.
 */
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { OrigemDoNegocio } from "@/lib/leads/bloco-de-origem";

import { BlocoDeOrigem } from "./OrigemDoNegocio";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

const COMPLETA: OrigemDoNegocio = {
  vazio: false,
  anuncio: {
    de: "negocio",
    titulo: "Casa nova com renda",
    texto: "E se você pudesse...",
    url: "https://www.instagram.com/p/AbC/",
    miniatura: "https://scontent.cdninstagram.com/m.jpg",
    ad_id: "120250000000000001",
    ad_nome: "Vídeo 3",
    conjunto_id: "55",
    conjunto_nome: "Público frio",
    campanha_id: "77",
    campanha_nome: "Lançamento",
    rede: "instagram",
    midia: "video",
    ctwa_clid: "AfgCLIQUE",
  },
  rastreio: {
    de: "negocio",
    utm_source: "ig",
    utm_medium: "paid",
    utm_campaign: "lancamento",
    utm_content: "video-3",
    utm_term: "casa",
    fbclid: "FB1",
    gclid: "G1",
    pagina: "https://loja.exemplo/oferta",
  },
};

function linhas(grupo: HTMLElement) {
  return within(grupo)
    .getAllByRole("term")
    .map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);
}

describe("BlocoDeOrigem", () => {
  it("com dados completos: anúncio, nomes com id, rede, mídia, clique, UTMs e página", () => {
    const { container } = render(<BlocoDeOrigem origem={COMPLETA} />);
    const anuncio = container.querySelector('[data-origem-grupo="anuncio"]') as HTMLElement;
    const rastreio = container.querySelector('[data-origem-grupo="rastreio"]') as HTMLElement;

    expect(within(anuncio).getByTestId("anuncio-card")).toHaveTextContent("Casa nova com renda");
    expect(within(anuncio).getByTestId("anuncio-card").querySelector("img")).toHaveAttribute(
      "src",
      "https://scontent.cdninstagram.com/m.jpg",
    );
    expect(linhas(anuncio)).toEqual([
      ["Anúncio", "Vídeo 3(120250000000000001)"],
      ["Conjunto", "Público frio(55)"],
      ["Campanha", "Lançamento(77)"],
      ["Rede", "Instagram"],
      ["Mídia", "Vídeo"],
      ["ctwa_clid", "AfgCLIQUE"],
    ]);
    expect(linhas(rastreio)).toEqual([
      ["utm_source", "ig"],
      ["utm_medium", "paid"],
      ["utm_campaign", "lancamento"],
      ["utm_content", "video-3"],
      ["utm_term", "casa"],
      ["fbclid", "FB1"],
      ["gclid", "G1"],
      ["Página de captura", "https://loja.exemplo/oferta"],
    ]);
    expect(screen.getByRole("link", { name: "https://loja.exemplo/oferta" })).toHaveAttribute(
      "href",
      "https://loja.exemplo/oferta",
    );
    // Tudo do negócio: nenhum selo "Do contato".
    expect(screen.queryByTestId("origem-do-contato")).toBeNull();
    expect(screen.queryByTestId("origem-vazia")).toBeNull();
  });

  it("só UTMs: sem cartão de anúncio, só as linhas preenchidas", () => {
    const { container } = render(
      <BlocoDeOrigem
        origem={{
          vazio: false,
          anuncio: null,
          rastreio: {
            de: "negocio",
            utm_source: "google",
            utm_medium: "cpc",
            utm_campaign: null,
            utm_content: null,
            utm_term: null,
            fbclid: null,
            gclid: null,
            pagina: null,
          },
        }}
      />,
    );
    expect(screen.queryByTestId("anuncio-card")).toBeNull();
    expect(container.querySelector('[data-origem-grupo="anuncio"]')).toBeNull();
    const rastreio = container.querySelector('[data-origem-grupo="rastreio"]') as HTMLElement;
    expect(linhas(rastreio)).toEqual([
      ["utm_source", "google"],
      ["utm_medium", "cpc"],
    ]);
  });

  it("dado do contato leva o selo 'Do contato'", () => {
    render(
      <BlocoDeOrigem
        origem={{ ...COMPLETA, anuncio: { ...COMPLETA.anuncio!, de: "contato" }, rastreio: null }}
      />,
    );
    expect(screen.getByTestId("origem-do-contato")).toHaveTextContent("Do contato");
  });

  it("anúncio sem nome nem id de anúncio, conjunto e campanha: essas linhas não aparecem vazias", () => {
    const { container } = render(
      <BlocoDeOrigem
        origem={{
          ...COMPLETA,
          anuncio: {
            ...COMPLETA.anuncio!,
            ad_id: null,
            ad_nome: null,
            conjunto_id: null,
            conjunto_nome: null,
            campanha_id: null,
            campanha_nome: null,
          },
          rastreio: null,
        }}
      />,
    );
    const grupo = container.querySelector<HTMLElement>('[data-origem-grupo="anuncio"]')!;
    expect(linhas(grupo).map(([r]) => r)).toEqual(["Rede", "Mídia", "ctwa_clid"]);
  });

  it("vazio: uma linha curta, nada inventado", () => {
    const { container } = render(<BlocoDeOrigem origem={{ vazio: true, anuncio: null, rastreio: null }} />);
    expect(screen.getByTestId("origem-vazia")).toHaveTextContent("Origem não registrada");
    expect(container.querySelectorAll("dt")).toHaveLength(0);
  });

  it("miniatura de host fora da Meta não é carregada, mesmo chegando ao cartão", () => {
    render(
      <BlocoDeOrigem
        origem={{ ...COMPLETA, anuncio: { ...COMPLETA.anuncio!, miniatura: "https://rastreador.exemplo/p.gif" } }}
      />,
    );
    expect(screen.getByTestId("anuncio-card").querySelector("img")).toBeNull();
  });
});
