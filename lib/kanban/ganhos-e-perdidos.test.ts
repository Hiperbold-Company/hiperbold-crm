import { describe, expect, it } from "vitest";

import { colunasVisiveis, idsDasEtapasEscondidas, pedeFechados } from "./ganhos-e-perdidos";

const ETAPAS = [
  { id: "novo", is_won: false, is_lost: false },
  { id: "pago", is_won: true, is_lost: false },
  { id: "perdido", is_won: false, is_lost: true },
];

describe("perdidos fora do quadro", () => {
  it("só 1/true pedem os fechados", () => {
    expect(pedeFechados("1")).toBe(true);
    expect(pedeFechados("true")).toBe(true);
    expect(pedeFechados(null)).toBe(false);
    expect(pedeFechados("0")).toBe(false);
  });
  it("só a etapa de perda se esconde; a de ganho fica", () => {
    expect(idsDasEtapasEscondidas(ETAPAS)).toEqual(["perdido"]);
  });
  it("as colunas visíveis tiram a de perda só quando escondida", () => {
    expect(colunasVisiveis(ETAPAS, true).map((e) => e.id)).toEqual(["novo", "pago"]);
    expect(colunasVisiveis(ETAPAS, false).map((e) => e.id)).toEqual(["novo", "pago", "perdido"]);
  });
});
