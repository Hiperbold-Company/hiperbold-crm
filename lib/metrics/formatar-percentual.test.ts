import { describe, expect, it } from "vitest";

import { formatarPercentual } from "./formatar-percentual";
import { rotuloPorQuantidade, semMetaNoMes } from "./meta-do-mes";

describe("formatarPercentual", () => {
  it("usa o separador decimal do idioma da tela", () => {
    expect(formatarPercentual(54.8, "en-US")).toBe("54.8%");
    expect(formatarPercentual(54.8, "pt-BR")).toBe("54,8%");
  });
  it("variação com sinal usa o mesmo separador", () => {
    expect(formatarPercentual(44.2, "en-US", { comSinal: true })).toBe("+44.2%");
    expect(formatarPercentual(44.2, "pt-BR", { comSinal: true })).toBe("+44,2%");
    expect(formatarPercentual(0, "en-US", { comSinal: true })).toBe("0%");
  });
  it("respeita as casas pedidas", () => {
    expect(formatarPercentual(12.345, "en-US", { casas: 2 })).toBe("12.35%");
    expect(formatarPercentual(12.6, "en-US", { casas: 0 })).toBe("13%");
  });
});

describe("rotuloPorQuantidade", () => {
  it("singular só para 1", () => {
    expect(rotuloPorQuantidade(1, "ganho", "ganhos")).toBe("ganho");
    expect(rotuloPorQuantidade(0, "ganho", "ganhos")).toBe("ganhos");
    expect(rotuloPorQuantidade(2, "ganho", "ganhos")).toBe("ganhos");
  });
});

describe("semMetaNoMes", () => {
  const vazio = { metasDeVendas: [], metaReceita: null, metasReceitaVendedores: [] };
  it("sem nenhuma meta: verdadeiro", () => {
    expect(semMetaNoMes(vazio)).toBe(true);
  });
  it("só a meta de receita da empresa (61%) já é meta cadastrada", () => {
    expect(semMetaNoMes({ ...vazio, metaReceita: { percentual: 61 } })).toBe(false);
  });
  it("meta de vendas ou de receita por vendedor também conta", () => {
    expect(semMetaNoMes({ ...vazio, metasDeVendas: [{}] })).toBe(false);
    expect(semMetaNoMes({ ...vazio, metasReceitaVendedores: [{}] })).toBe(false);
  });
});
