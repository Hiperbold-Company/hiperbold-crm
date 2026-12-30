import { describe, expect, it } from "vitest";
import {
  calcularNovoValorNegocio,
  descricaoJaTrazOPreco,
  formatarPrecoProduto,
  montarMensagemDoProduto,
} from "./mensagem-do-produto";

const produto = {
  nome: "Cartão de Visita 1000un",
  codigo: "CV-1000",
  descricao: "Couchê 300g com verniz localizado.",
  preco_cents: 8990,
  moeda: "BRL",
};

describe("mensagem-do-produto", () => {
  it("formata preço em centavos na moeda informada com fallback para BRL", () => {
    expect(formatarPrecoProduto(8990, "BRL", "pt-BR")).toContain("89,90");
    expect(formatarPrecoProduto(8990, "INVALIDA", "pt-BR")).toContain("89,90");
  });

  it("monta mensagem unitária e multi-quantidade com descrição", () => {
    const unitaria = montarMensagemDoProduto(produto, 1, "pt-BR");
    expect(unitaria).toContain("*Cartão de Visita 1000un* (CV-1000)");
    expect(unitaria).toContain("Preço:");
    expect(unitaria).toContain("89,90");
    expect(unitaria).toContain("Couchê 300g");

    const multipla = montarMensagemDoProduto(produto, 3, "pt-BR");
    expect(multipla).toContain("Quantidade: 3");
    expect(multipla).toContain("269,70");
  });

  it("calcula novo valor do negócio em centavos inteiros nos modos somar e substituir", () => {
    expect(calcularNovoValorNegocio(10_000, 8990, 2, "somar")).toBe(27_980);
    expect(calcularNovoValorNegocio(null, 8990, 2, "somar")).toBe(17_980);
    expect(calcularNovoValorNegocio(10_000, 8990, 2, "substituir")).toBe(17_980);
  });
});

describe("produto do catálogo do WhatsApp", () => {
  const semNbsp = (s: string) => s.replace(/\u00a0/g, " ");
  const descricao = `Sedan 2020 automático\n\nR$ 78.900,00\n\n${"Único dono. ".repeat(40)}\nFim`;
  const doWhatsApp = {
    nome: "Sedan 2020",
    codigo: "24519876543210987",
    descricao,
    preco_cents: 7_890_000,
    moeda: "BRL",
    origem: "whatsapp",
  };

  it("não mostra o código, manda a descrição inteira com as quebras e não repete o preço", () => {
    const texto = montarMensagemDoProduto(doWhatsApp, 1, "pt-BR");
    expect(texto).toBe(`*Sedan 2020*\n\n${descricao.trim()}`);
    expect(texto.length).toBeGreaterThan(280);
  });

  it("sem o preço na descrição, a linha de preço entra", () => {
    const texto = semNbsp(montarMensagemDoProduto({ ...doWhatsApp, descricao: "78.900 km rodados" }, 1, "pt-BR"));
    expect(texto).toBe("*Sedan 2020*\nPreço: R$ 78.900,00\n\n78.900 km rodados");
  });

  it("sem preço nenhum, não manda uma linha de preço vazia", () => {
    const texto = montarMensagemDoProduto({ ...doWhatsApp, preco_cents: null, descricao: "Consulte" }, 1, "pt-BR");
    expect(texto).toBe("*Sedan 2020*\n\nConsulte");
  });

  it("com quantidade, o total aparece mesmo com o preço unitário na descrição", () => {
    const texto = semNbsp(montarMensagemDoProduto(doWhatsApp, 2, "pt-BR"));
    expect(texto).toContain("Total: R$ 157.800,00");
    expect(texto).not.toContain("24519876543210987");
  });

  it("as demais origens seguem como eram: código, preço e corte em 280", () => {
    for (const origem of ["manual", "planilha", "feed", undefined]) {
      const texto = montarMensagemDoProduto({ ...doWhatsApp, origem }, 1, "pt-BR");
      expect(texto).toContain("(24519876543210987)");
      expect(texto).toContain("Preço: ");
      expect(texto.endsWith("...")).toBe(true);
      expect(texto.split("\n\n").slice(1).join("\n\n")).toHaveLength(280);
    }
  });
});

describe("descricaoJaTrazOPreco", () => {
  it.each([
    ["Por R$ 78.900,00 à vista", "BRL", true],
    ["Por R$\u00a078.900,00.", "BRL", true],
    ["*R$78.900*", "BRL", true],
    ["BRL 78900", "BRL", true],
    ["R$ 78.900,50", "BRL", false],
    ["R$ 178.900,00", "BRL", false],
    ["78.900 km", "BRL", false],
    ["US$ 78,900.00", "BRL", false],
    ["R$ 78.900,00", "USD", false],
    ["$78,900.00", "USD", true],
  ])("%s em %s: %s", (texto, moeda, esperado) => {
    expect(descricaoJaTrazOPreco(texto, 7_890_000, moeda, "pt-BR")).toBe(esperado);
  });
});
