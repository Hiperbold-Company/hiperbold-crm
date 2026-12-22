import { describe, expect, it } from "vitest";

import { lerMarcaDeRetomada, marcaConfirmada } from "./retomada-da-ia";

const CEDO = "2026-12-22T10:00:00.123456+00:00";
const TARDE = "2026-12-22T11:00:00.000Z";

describe("a marca da devolução lida com a confirmação", () => {
  it("confirmar uma conversa que já estava com a IA não mexe em `em`", () => {
    expect(marcaConfirmada({ em: CEDO, por: "pessoa" }, "pessoa", new Date(TARDE))).toEqual({
      em: CEDO,
      por: "pessoa",
      confirmada_em: TARDE,
    });
  });

  it.each([
    ["só a devolução", { em: CEDO, por: "pessoa" }, CEDO],
    ["só a confirmação", marcaConfirmada(null, "pessoa", new Date(TARDE)), TARDE],
    ["as duas: vale a mais nova", { em: CEDO, por: "pessoa", confirmada_em: TARDE }, TARDE],
    ["confirmação ilegível não conta", { em: CEDO, por: "pessoa", confirmada_em: "ontem" }, CEDO],
  ])("%s", (_n, ia_retomada, em) => {
    expect(lerMarcaDeRetomada({ ia_retomada })?.em).toBe(em);
  });

  it("sem instante legível não há marca", () => {
    expect(lerMarcaDeRetomada({ ia_retomada: { por: "pessoa", confirmada_em: 3 } })).toBeNull();
  });
});
