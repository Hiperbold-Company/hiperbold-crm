/**
 * O BLOCO ORIGEM MOSTRA O ÚLTIMO TOQUE E O PRIMEIRO (decisão do dono do produto, 18/12/2026).
 *
 * A regra (`montarOrigemDoNegocio`) e a tela (`BlocoDeOrigem`), com o `source_metadata` no
 * formato que o recadastro grava (`lib/leads/ultimo-toque.ts`).
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { BlocoDeOrigem } from "@/components/kanban/OrigemDoNegocio";
import { montarOrigemDoNegocio } from "@/lib/leads/bloco-de-origem";
import { recortarValores } from "@/lib/campos/recorte-por-papel";
import { comUltimoToque, extrairToqueDeOrigem, lerUltimoToque, recortarComUltimoToque } from "@/lib/leads/ultimo-toque";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

const CARIMBO = { registradoEm: "2026-12-18T12:00:00.000Z", webhookSourceId: "fonte-1", origemProvada: false };

/** O negócio como nasceu por formulário: primeiro toque nas chaves planas e no campo do funil. */
const PRIMEIRO = { webhook_source_id: "fonte-1", utm_source: "google", utm_campaign: "black" };

describe("montarOrigemDoNegocio com último toque", () => {
  it("último toque diferente: ele vai para `rastreio` e o primeiro para `primeiro_rastreio`", () => {
    const o = montarOrigemDoNegocio({
      mensagem: null,
      metadataDoNegocio: comUltimoToque(PRIMEIRO, { utm_source: "instagram", fbclid: "FB9" }, CARIMBO),
      camposDoNegocio: { utm_source: "google" },
      metadataDoContato: null,
    });
    expect(o.rastreio).toMatchObject({ de: "negocio", utm_source: "instagram", fbclid: "FB9", utm_campaign: null });
    expect(o.primeiro_rastreio).toMatchObject({ de: "negocio", utm_source: "google", utm_campaign: "black" });
  });

  it("último toque igual ao primeiro: um grupo só, sem `primeiro_rastreio`", () => {
    const o = montarOrigemDoNegocio({
      mensagem: null,
      metadataDoNegocio: comUltimoToque(PRIMEIRO, { utm_source: "google", utm_campaign: "black" }, CARIMBO),
      camposDoNegocio: {},
      metadataDoContato: null,
    });
    expect(o.rastreio).toMatchObject({ utm_source: "google", utm_campaign: "black" });
    expect(o).not.toHaveProperty("primeiro_rastreio");
  });

  it("negócio nascido pela conversa (sem `webhook_source_id`) ainda mostra o último toque que recebeu", () => {
    const o = montarOrigemDoNegocio({
      mensagem: null,
      metadataDoNegocio: comUltimoToque({ copiado_do_contato: "x" }, { utm_source: "newsletter" }, CARIMBO),
      camposDoNegocio: {},
      metadataDoContato: { utm_source: "ig" },
    });
    expect(o.rastreio).toMatchObject({ de: "negocio", utm_source: "newsletter" });
    expect(o.primeiro_rastreio).toMatchObject({ de: "contato", utm_source: "ig" });
  });

  it("sem último toque, nada muda: o rastreio é o primeiro e não há segundo grupo", () => {
    const o = montarOrigemDoNegocio({
      mensagem: null,
      metadataDoNegocio: PRIMEIRO,
      camposDoNegocio: {},
      metadataDoContato: null,
    });
    expect(o.rastreio).toMatchObject({ utm_source: "google" });
    expect(o).not.toHaveProperty("primeiro_rastreio");
  });
});

describe("o retrato do último toque", () => {
  it("só chaves de origem, sem caixa, a primeira fonte vence; sem origem, nada", () => {
    expect(
      extrairToqueDeOrigem({ UTM_Source: " ig ", raw_phone: "5511", fbclid: "F" }, { Page_URL: "https://x.exemplo", utm_source: "outro" }),
    ).toEqual({ utm_source: "ig", fbclid: "F", page_url: "https://x.exemplo" });
    expect(extrairToqueDeOrigem({ raw_phone: "5511", cidade: "Varginha" })).toBeNull();
  });

  it("troca o retrato inteiro e preserva as outras chaves, a prova da Meta inclusive", () => {
    const antes = comUltimoToque(
      { utm_source: "google", meta_capi_lead_birth_v1: { ctwa_clid: "C" } },
      { utm_source: "a", utm_campaign: "b" },
      CARIMBO,
    );
    const depois = comUltimoToque(antes, { utm_source: "c" }, CARIMBO);
    expect(depois.meta_capi_lead_birth_v1).toEqual({ ctwa_clid: "C" });
    expect(depois.utm_source).toBe("google");
    expect(lerUltimoToque(depois)).toEqual({ utm_source: "c" });
  });
});

describe("campo restrito não vaza pelo último toque", () => {
  it("quem não é administrador perde a chave restrita no topo E no último toque", () => {
    const meta = comUltimoToque({ utm_campaign: "segredo", utm_source: "google" }, { utm_campaign: "outro-segredo", utm_source: "ig" }, CARIMBO);
    const restritas = new Set(["utm_campaign"]);
    const r = recortarComUltimoToque(meta, (v) => recortarValores(v, restritas, "agent")) as Record<string, unknown>;
    expect(r).not.toHaveProperty("utm_campaign");
    expect(r.utm_source).toBe("google");
    expect(r.ultimo_toque).not.toHaveProperty("utm_campaign");
    expect(lerUltimoToque(r)).toEqual({ utm_source: "ig" });
  });
});

describe("BlocoDeOrigem com os dois toques", () => {
  it("'Mais recente' em cima, 'Primeiro contato' embaixo, cada um com as suas UTMs", () => {
    const origem = montarOrigemDoNegocio({
      mensagem: null,
      metadataDoNegocio: comUltimoToque(PRIMEIRO, { utm_source: "instagram" }, CARIMBO),
      camposDoNegocio: {},
      metadataDoContato: null,
    });
    const { container } = render(<BlocoDeOrigem origem={origem} />);
    const grupos = [...container.querySelectorAll<HTMLElement>('[data-origem-grupo="rastreio"]')];
    expect(grupos.map((g) => g.dataset.origemToque)).toEqual(["ultimo", "primeiro"]);
    expect(screen.getByTestId("origem-rotulo-ultimo")).toHaveTextContent("Mais recente");
    expect(screen.getByTestId("origem-rotulo-primeiro")).toHaveTextContent("Primeiro contato");
    expect(grupos[0]).toHaveTextContent("instagram");
    expect(grupos[0]).not.toHaveTextContent("google");
    expect(grupos[1]).toHaveTextContent("google");
    expect(grupos[1]).toHaveTextContent("black");
  });

  it("um toque só: um grupo, sem rótulo", () => {
    const origem = montarOrigemDoNegocio({
      mensagem: null,
      metadataDoNegocio: PRIMEIRO,
      camposDoNegocio: {},
      metadataDoContato: null,
    });
    const { container } = render(<BlocoDeOrigem origem={origem} />);
    expect(container.querySelectorAll('[data-origem-grupo="rastreio"]')).toHaveLength(1);
    expect(screen.queryByTestId("origem-rotulo-ultimo")).toBeNull();
    expect(screen.queryByTestId("origem-rotulo-primeiro")).toBeNull();
  });
});
