/**
 * D-133: a versão dos Termos de Uso acompanha o texto. O aceite gravado no pedido e no onboarding
 * só diz alguma coisa se a versão muda quando o texto muda; este teste trava a impressão digital do
 * arquivo da página junto com a versão. Se ele falhou porque você editou os Termos: troque
 * `VERSAO_DOS_TERMOS` (`lib/legal/versao-dos-termos.ts`) para a data de hoje e atualize os dois
 * valores do registro abaixo.
 *
 * Desde 10/11/2026 a impressão é só do TEXTO (o que está dentro de `<main>`): o menu e o rodapé do
 * site mudam sem mudar os Termos, e trocar a versão por causa do menu diria ao cliente que o
 * contrato mudou quando não mudou. Pela mesma razão, 20/12/2026 trocou só a impressão: saiu a faixa
 * "Rascunho para revisão jurídica" e mudou a marcação do site novo; nenhuma cláusula mudou.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { VERSAO_DOS_TERMOS_EM_INGLES } from "@/lib/legal/termos-do-pais";
import { VERSAO_DOS_TERMOS } from "@/lib/legal/versao-dos-termos";

const REGISTRO = {
  versao: "2026-10-29",
  impressaoDaPagina: "0157138aea5430fcb4760421da78a4bff293727abf28ce92ffc4d1268a0f6c07",
};

// Termos em inglês (quem paga em dólar, pela Stripe). Mesma regra: texto mudou, versão muda.
const REGISTRO_EM_INGLES = {
  versao: "en-2026-12-20",
  impressaoDaPagina: "90a467be8079c333a067a030e3b6f05610d1d086b9f715e824f8a49e2a0f9d14",
};

function impressaoDoTexto(caminho: string): string | undefined {
  const pagina = readFileSync(join(process.cwd(), caminho), "utf8").replace(/\r\n/g, "\n");
  const texto = /<main[^>]*>([\s\S]*?)<\/main>/.exec(pagina)?.[1];
  return texto ? createHash("sha256").update(texto).digest("hex") : undefined;
}

describe("versão dos Termos de Uso", () => {
  it("é uma data AAAA-MM-DD", () => {
    expect(VERSAO_DOS_TERMOS).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("o texto da página dos Termos é o que a versão vigente descreve", () => {
    const pagina = readFileSync(join(process.cwd(), "public/site/termos/index.html"), "utf8").replace(/\r\n/g, "\n");
    const texto = /<main[^>]*>([\s\S]*?)<\/main>/.exec(pagina)?.[1];
    expect(texto, "a página dos Termos perdeu o <main>").toBeTruthy();
    const impressao = createHash("sha256").update(texto ?? "").digest("hex");
    expect(
      impressao,
      "o texto dos Termos mudou: atualize VERSAO_DOS_TERMOS e o registro deste teste",
    ).toBe(REGISTRO.impressaoDaPagina);
    expect(VERSAO_DOS_TERMOS).toBe(REGISTRO.versao);
  });

  it("o texto dos Termos em inglês é o que a versão em inglês descreve", () => {
    const impressao = impressaoDoTexto("public/site/en/legal/terms/index.html");
    expect(impressao, "a página dos Termos em inglês sumiu ou perdeu o <main>").toBeTruthy();
    expect(
      impressao,
      "o texto dos Termos em inglês mudou: atualize VERSAO_DOS_TERMOS_EM_INGLES e o registro deste teste",
    ).toBe(REGISTRO_EM_INGLES.impressaoDaPagina);
    expect(VERSAO_DOS_TERMOS_EM_INGLES).toBe(REGISTRO_EM_INGLES.versao);
  });
});
