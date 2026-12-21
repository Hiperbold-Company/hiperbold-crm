import { describe, expect, it } from "vitest";

import { provedorPeloPais } from "@/lib/billing/stripe/provedor";
import { termosDoPais, VERSAO_DOS_TERMOS_EM_INGLES } from "./termos-do-pais";
import { VERSAO_DOS_TERMOS } from "./versao-dos-termos";

describe("termosDoPais", () => {
  it("Estados Unidos lê e aceita o texto em inglês", () => {
    expect(termosDoPais("US")).toEqual({
      versao: "en-2026-12-20",
      linkDosTermos: "/en/legal/terms",
      linkDaPrivacidade: "/en/legal/privacy",
    });
    expect(termosDoPais(" us ").versao).toBe(VERSAO_DOS_TERMOS_EM_INGLES);
  });

  it("Brasil, outro país, vazio e desconhecido seguem no português, com a versão de sempre", () => {
    for (const pais of ["BR", "PT", "", null, undefined, "XX"]) {
      expect(termosDoPais(pais)).toEqual({
        versao: "2026-10-29",
        linkDosTermos: "/legal/terms",
        linkDaPrivacidade: "/legal/privacy",
      });
    }
    expect(termosDoPais("BR").versao).toBe(VERSAO_DOS_TERMOS);
  });

  it("o texto em inglês é exatamente o de quem paga pela Stripe pelo país", () => {
    for (const pais of ["US", "us", "BR", "PT", "", null, "MX"]) {
      expect(termosDoPais(pais).versao === VERSAO_DOS_TERMOS_EM_INGLES).toBe(provedorPeloPais(pais) === "stripe");
    }
  });

  it("a versão em inglês cabe na coluna (até 40 caracteres) e se distingue da portuguesa", () => {
    expect(VERSAO_DOS_TERMOS_EM_INGLES).toMatch(/^en-\d{4}-\d{2}-\d{2}$/);
    expect(VERSAO_DOS_TERMOS_EM_INGLES.length).toBeLessThanOrEqual(40);
    expect(VERSAO_DOS_TERMOS_EM_INGLES).not.toBe(VERSAO_DOS_TERMOS);
  });
});
