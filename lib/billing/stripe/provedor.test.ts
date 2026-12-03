import { describe, expect, it } from "vitest";

import { provedorDosPlanos } from "./provedor";

describe("provedorDosPlanos", () => {
  it("país Estados Unidos assina pela Stripe, em qualquer grafia", () => {
    expect(provedorDosPlanos("US")).toBe("stripe");
    expect(provedorDosPlanos(" us ")).toBe("stripe");
  });

  it("Brasil, outro país, vazio ou desconhecido seguem no Asaas", () => {
    for (const pais of ["BR", "br", "PT", "USA", "", "  ", null, undefined]) {
      expect(provedorDosPlanos(pais)).toBe("asaas");
    }
  });
});
