import { describe, expect, it } from "vitest";

import { colunasVisiveis, idsDasEtapasDeFechamento, pedeFechados } from "./ganhos-e-perdidos";

const ETAPAS = [
  { id: "novo", is_won: false, is_lost: false },
  { id: "pago", is_won: true, is_lost: false },
  { id: "perdido", is_won: false, is_lost: true },
];

describe("ganhos e perdidos", () => {
  it("só 1/true pedem os fechados", () => {
    expect(pedeFechados("1")).toBe(true);
    expect(pedeFechados("true")).toBe(true);
    expect(pedeFechados(null)).toBe(false);
    expect(pedeFechados("0")).toBe(false);
  });
  it("as etapas de fechamento são as de ganho e as de perda", () => {
    expect(idsDasEtapasDeFechamento(ETAPAS)).toEqual(["pago", "perdido"]);
  });
  it("as colunas visíveis tiram as de fechamento só quando escondidas", () => {
    expect(colunasVisiveis(ETAPAS, true).map((e) => e.id)).toEqual(["novo"]);
    expect(colunasVisiveis(ETAPAS, false).map((e) => e.id)).toEqual(["novo", "pago", "perdido"]);
  });
});
