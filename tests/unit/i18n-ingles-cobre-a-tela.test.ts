/**
 * O INGLÊS COBRE A TELA — o mesmo que `i18n-espanhol-cobre-a-tela` cobra do
 * espanhol, agora para o catálogo que o seletor oferece (`en`). Sem lista de
 * exceção: frase nova sem inglês reprova.
 *
 * Três réguas, porque cada uma alcança o que as outras não veem:
 *  1. toda chave que a varredura resolve em `t()`/`traduzir()` — `app/api`
 *     incluída, que é onde moram as recusas de rota lidas na tela;
 *  2. toda entrada do dicionário;
 *  3. o literal em português que chega a `t()` por variável ou mapa do próprio
 *     arquivo (`helpers/rotulo-por-variavel`), mesmo sem entrada no dicionário.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DICIONARIO } from "@/lib/i18n/dicionario";

import { AREAS_DE_PRODUTO, varrerChavesDeI18n } from "./helpers/chave-dinamica";
import { frasesPorVariavel } from "./helpers/rotulo-por-variavel";

const EN = JSON.parse(
  readFileSync(join(process.cwd(), "lib/i18n/traducoes/en.json"), "utf8"),
) as Record<string, string>;

const temIngles = (chave: string): boolean =>
  Boolean(DICIONARIO[chave]?.en) || Object.hasOwn(EN, chave);

const COMO_CONSERTAR =
  'Conserto: "en" na entrada de lib/i18n/dicionario.ts, ou a frase em lib/i18n/traducoes/en.json.';

describe("o inglês cobre a tela", () => {
  const varredura = varrerChavesDeI18n(AREAS_DE_PRODUTO);

  it("a varredura enxerga as rotas — o verde abaixo não é vacuidade", () => {
    const deRota = [...varredura.chaves.values()].filter((onde) => onde[0]?.startsWith("app/api/"));
    expect(varredura.arquivosVarridos).toBeGreaterThan(300);
    expect(deRota.length).toBeGreaterThan(100);
  });

  it("toda frase passada a t()/traduzir() tem inglês", () => {
    const faltam = [...varredura.chaves.entries()]
      .filter(([chave]) => !temIngles(chave))
      .map(([chave, onde]) => `${onde[0]} → ${JSON.stringify(chave)}`);
    expect(faltam, `${faltam.length} frase(s) sem inglês. ${COMO_CONSERTAR}`).toEqual([]);
  });

  it("toda entrada do dicionário tem inglês", () => {
    const faltam = Object.keys(DICIONARIO).filter((chave) => !temIngles(chave));
    expect(faltam, `${faltam.length} entrada(s) sem inglês. ${COMO_CONSERTAR}`).toEqual([]);
  });

  it("a frase que chega a t() por variável ou mapa tem inglês", () => {
    const porVariavel = frasesPorVariavel(AREAS_DE_PRODUTO);
    expect(porVariavel.size).toBeGreaterThan(50);
    const faltam = [...porVariavel]
      .filter(([chave]) => !temIngles(chave))
      .map(([chave, onde]) => `${onde} → ${JSON.stringify(chave)}`);
    expect(faltam, `${faltam.length} frase(s) sem inglês. ${COMO_CONSERTAR}`).toEqual([]);
  });
});
