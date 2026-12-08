import { describe, expect, it } from "vitest";

import { ocultaLevadosParaOutroFunil } from "./levados-para-outro-funil";

const linha = (id: string, status: string, lost_reason: string | null = null) => ({ id, status, lost_reason });

describe("ocultaLevadosParaOutroFunil", () => {
  const quadro = [
    linha("aberto", "open"),
    linha("ganho", "won"),
    linha("perdido-preco", "lost", "price"),
    linha("perdido-levado", "lost", "moved_to_another_pipeline"),
    // Reaberto depois da troca: o motivo ficou, mas o negócio está aberto e fica.
    linha("reaberto-com-motivo-velho", "open", "moved_to_another_pipeline"),
  ];

  it("tira só o PERDIDO com motivo de troca de funil", () => {
    expect(ocultaLevadosParaOutroFunil(quadro).map((l) => l.id)).toEqual([
      "aberto",
      "ganho",
      "perdido-preco",
      "reaberto-com-motivo-velho",
    ]);
  });

  it("mantém o negócio pedido pelo link", () => {
    expect(ocultaLevadosParaOutroFunil(quadro, "perdido-levado").map((l) => l.id)).toContain("perdido-levado");
  });

  it("não muda a lista de entrada", () => {
    const copia = [...quadro];
    ocultaLevadosParaOutroFunil(quadro);
    expect(quadro).toEqual(copia);
  });
});
