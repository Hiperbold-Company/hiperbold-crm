import { describe, expect, it } from "vitest";

import { planejarRodada, type ProdutoDoCatalogo } from "@/lib/catalogo/feed";
import { adaptarCatalogo, mesmoNumero, milesimosParaCentavos, type ProdutoDoWhatsApp } from "@/lib/catalogo/whatsapp-catalogo";

const t = (texto: string) => texto;
const AGORA = new Date("2026-12-30T12:00:00Z");

function produto(id: string, extra: Partial<ProdutoDoWhatsApp> = {}, fotos = 2, assinatura = "a"): ProdutoDoWhatsApp {
  return {
    id,
    name: `Produto ${id}`,
    description: "Linha um\nLinha dois",
    price: "78900000",
    currency: "BRL",
    is_hidden: false,
    is_sanctioned: false,
    status_info: { status: "APPROVED" },
    media: {
      images: Array.from({ length: fotos }, (_, i) => ({
        id: `${id}-f${i}`,
        original_image_url: `https://media.example/${id}/${i}.jpg?assinatura=${assinatura}`,
        request_image_url: `https://media.example/${id}/${i}-100px.jpg`,
      })),
    },
    ...extra,
  };
}

const adaptar = (...produtos: ProdutoDoWhatsApp[]) => adaptarCatalogo(produtos, { moeda: "BRL", t, agora: AGORA });

function planejar(produtos: ProdutoDoWhatsApp[], existentes: ProdutoDoCatalogo[] = [], trocaDeFonte = false) {
  const { registros, recusados } = adaptar(...produtos);
  return planejarRodada(registros, { existentes, origem: "whatsapp", recusados, moeda: "BRL", trocaDeFonte });
}

/** A linha que a rodada anterior gravou para este produto. */
function gravado(id: string, extra: Partial<ProdutoDoCatalogo> = {}): ProdutoDoCatalogo {
  return {
    id: `linha-${id}`,
    id_externo: id,
    nome: `Produto ${id}`,
    descricao: "Linha um\nLinha dois",
    preco_cents: 7_890_000,
    fotos: ["o/p/1.jpg", "o/p/2.jpg"],
    fotos_origem: [`whatsapp:${id}-f0`, `whatsapp:${id}-f1`],
    quantidade: 0,
    controla_estoque: false,
    ativo: true,
    ...extra,
  };
}

describe("preço em milésimos", () => {
  it.each([
    ["78900000", 7_890_000],
    ["19990", 1_999],
    ["0", 0],
    ["19995", null],
    ["19,90", null],
    ["-10", null],
    ["", null],
  ])("%s vira %s centavos", (valor, centavos) => expect(milesimosParaCentavos(valor)).toBe(centavos));

  it("78900000 é R$ 78.900,00 no plano, e não 78 milhões", () => {
    expect(planejar([produto("1")]).criar[0]).toMatchObject({ preco_cents: 7_890_000, codigo: "1", quantidade: null });
  });

  it.each([undefined, "", "0"])("sem preço (%s) vira preço variável", (price) => {
    const plano = planejar([produto("1", { price })]);
    expect(plano.criar[0]!.preco_cents).toBeNull();
    expect(plano.errosPorItem).toEqual([]);
  });

  it("preço ilegível ou em outra moeda recusa o item com motivo, sem desativá-lo", () => {
    const plano = planejar(
      [produto("1", { price: "abc" }), produto("2", { currency: "USD" }), produto("3")],
      [gravado("1"), gravado("2"), gravado("3")],
    );
    expect(plano.errosPorItem.map((e) => e.referencia)).toEqual(["1", "2"]);
    expect(plano.errosPorItem[1]!.motivo).toContain("USD");
    expect(plano.desativar).toEqual([]);
    expect(plano.inalterados).toBe(1);
  });

  it.each([
    [{ price: "70000000" }, "7000000"],
    [{ price: "70000000", start_date: "2026-12-01T00:00:00Z", end_date: "2027-01-31T00:00:00Z" }, "7000000"],
    [{ price: "70000000", end_date: "2026-12-29T00:00:00Z" }, "7890000"],
    [{ price: "70000000", end_date: "amanhã" }, "7890000"],
    [{ price: "99000000" }, "7890000"],
    [{ price: "0" }, "7890000"],
    ["70000000", "7890000"],
  ])("promoção %j: vale %s", (sale_price, esperado) => {
    expect(adaptar(produto("1", { sale_price })).registros[0]!.preco_cents).toBe(esperado);
  });
});

describe("fotos", () => {
  it("8 fotos viram as 5 primeiras, pela identidade, com a URL original à parte", () => {
    const { registros, urls } = adaptar(produto("1", {}, 8));
    expect(registros[0]!.fotos).toEqual([0, 1, 2, 3, 4].map((i) => `whatsapp:1-f${i}`));
    expect(urls.get("whatsapp:1-f0")).toBe("https://media.example/1/0.jpg?assinatura=a");
    expect([...urls.values()].some((u) => u.includes("100px"))).toBe(false);
  });

  it("URL assinada trocada não é mudança; foto trocada é", () => {
    expect(planejar([produto("1", {}, 2, "outra")], [gravado("1")])).toMatchObject({ inalterados: 1, atualizar: [] });
    expect(planejar([produto("1", {}, 3)], [gravado("1")]).atualizar[0]).toMatchObject({ mudou: ["fotos"] });
  });
});

describe("situação e fotos que não dá para afirmar", () => {
  it.each([undefined, {}, { status: "OUTRA" }])("status_info %j: recusado com motivo, nunca desativado", (status_info) => {
    const plano = planejar([produto("1", { status_info })], [gravado("1")]);
    expect(plano.desativar).toEqual([]);
    expect(plano.recusa).toBeNull();
    expect(plano.errosPorItem).toMatchObject([{ referencia: "1" }]);
  });

  it("imagem sem endereço não altera as fotos do produto", () => {
    const comBuraco = produto("1", {}, 2);
    (comBuraco.media as { images: { original_image_url?: string }[] }).images[1]!.original_image_url = undefined;
    expect(planejar([comBuraco], [gravado("1")])).toMatchObject({ inalterados: 1, atualizar: [] });
  });

  it.each([
    ["+55 35 99999-0000", "553599990000", true],
    ["5535999990000", "5535999990001", false],
    ["", "", false],
  ])("mesmoNumero(%s, %s) = %s", (a, b, esperado) => expect(mesmoNumero(a, b)).toBe(esperado));
});

describe("descrição", () => {
  it("mantém as quebras de linha e não vê mudança na rodada seguinte", () => {
    const p = produto("1", { description: "  Azul  \r\n\r\n- 2 portas\r\n" });
    const criado = planejar([p]).criar[0]!;
    expect(criado.descricao).toBe("Azul\n\n- 2 portas");
    expect(planejar([p], [gravado("1", { descricao: criado.descricao })]).inalterados).toBe(1);
  });

  it("apagada no WhatsApp, é apagada aqui; acima do teto, recusa o item", () => {
    expect(planejar([produto("1", { description: "" })], [gravado("1")]).atualizar[0]!.campos).toEqual({ descricao: null });
    expect(planejar([produto("1", { description: "x".repeat(2001) })]).errosPorItem[0]!.motivo).toContain("descrição");
  });

  it("o feed continua juntando as linhas e não apaga a descrição", () => {
    const item = { id: "1", nome: "Produto 1", preco: "78900,00" };
    expect(planejarRodada([{ ...item, descricao: "a\n b" }], { existentes: [] }).criar[0]!.descricao).toBe("a b");
    expect(planejarRodada([item], { existentes: [gravado("1")] }).inalterados).toBe(1);
  });
});

describe("o que está fora do catálogo", () => {
  it("oculto, sancionado e não aprovado são desativados como quem saiu", () => {
    const plano = planejar(
      [
        produto("1", { is_hidden: true }),
        produto("2", { is_sanctioned: true }),
        produto("3", { status_info: { status: "REJECTED" } }),
        produto("4"),
      ],
      ["1", "2", "3", "4"].map((id) => gravado(id)),
    );
    expect(plano.desativar.map((d) => d.id_externo)).toEqual(["1", "2", "3"]);
  });

  it("lista vazia com produtos ativos é recusada, inclusive na troca de número", () => {
    expect(planejar([], [gravado("1")]).recusa).toContain("sem nenhum produto");
    expect(planejar([], [gravado("1")], true).recusa).toContain("sem nenhum produto");
  });

  it("mais da metade é recusada; na troca de número é o esperado", () => {
    const antigos = Array.from({ length: 12 }, (_, i) => gravado(`9${i}`));
    const comum = planejar([produto("1")], antigos);
    expect(comum.recusa).toContain("12 de 12");
    expect(comum.desativar).toEqual([]);
    const troca = planejar([produto("1")], antigos, true);
    expect(troca.recusa).toBeNull();
    expect(troca.desativar).toHaveLength(12);
  });

  it("produto repetido entre páginas conta uma vez, sem erro", () => {
    const plano = planejar([produto("1"), produto("1")]);
    expect(plano.criar).toHaveLength(1);
    expect(plano.errosPorItem).toEqual([]);
  });
});
