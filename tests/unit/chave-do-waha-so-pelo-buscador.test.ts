/**
 * Cerca: a chave do WAHA só sai por `buscarNoWaha` (`lib/waha/buscar-no-waha.ts`).
 *
 * O `fetch` cru segue redirecionamento e reenvia o `X-Api-Key` a quem ele apontar.
 * Vale o arquivo inteiro: quem cita a chave e tem `fetch` cru precisa estar na lista,
 * com o número exato de chamadas e o motivo. Número diferente = chamada nova a conferir.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const CONFERIDOS: Record<string, [chamadas: number, motivo: string]> = {
  "app/api/v1/health/route.ts": [2, "banco e Redis; o WAHA vai por buscarNoWaha"],
  "lib/ai/provider-validators.ts": [1, "chave da Anthropic, em endereço fixo dela"],
  "lib/messaging/media/waha-source.ts": [1, "redirect manual e guarda própria a cada salto"],
  "scripts/medir-acervo-waha.ts": [1, "redirect manual; roda sozinho, sem o resto do código"],
};

const CITA_A_CHAVE = /x-api-key|WAHA_API_KEY|wahaApiKey/i;
const FETCH_CRU = /(?<![\w$.])(?:(?:globalThis|global|window|self)\.)?fetch\(/g;

function fetchesComAChave(fonte: string): number {
  const codigo = fonte.replace(/^\s*\/\*[\s\S]*?\*\//gm, "").replace(/^\s*\/\/.*$/gm, "");
  return CITA_A_CHAVE.test(codigo) ? (codigo.match(FETCH_CRU) ?? []).length : 0;
}

function arquivos(pasta: string): string[] {
  return readdirSync(pasta, { withFileTypes: true }).flatMap((e) => {
    const caminho = join(pasta, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : arquivos(caminho);
    return /\.(ts|tsx|mts|js|mjs|cjs)$/.test(e.name) && !/\.test\.|\.spec\./.test(e.name) ? [caminho] : [];
  });
}

describe("X-Api-Key com fetch cru", () => {
  it("só nos arquivos conferidos, com o número de chamadas conferido", () => {
    const achados = ["app", "components", "hooks", "lib", "workers", "scripts"]
      .flatMap(arquivos)
      .map((caminho) => [caminho, fetchesComAChave(readFileSync(caminho, "utf8"))] as const)
      .filter(([caminho, n]) => n > 0 && caminho !== "lib/waha/buscar-no-waha.ts");
    expect(Object.fromEntries(achados)).toEqual(
      Object.fromEntries(Object.entries(CONFERIDOS).map(([caminho, [n]]) => [caminho, n])),
    );
  });

  it("a sonda enxerga a chamada nova, e não acusa a que usa o buscador", () => {
    expect(fetchesComAChave('await fetch(u, { headers: { "X-Api-Key": k } })')).toBe(1);
    expect(fetchesComAChave("globalThis.fetch(u, { headers: h(env.WAHA_API_KEY) })")).toBe(1);
    expect(fetchesComAChave('await buscarNoWaha(u, { headers: { "X-Api-Key": k } })')).toBe(0);
    expect(fetchesComAChave('// X-Api-Key\nawait fetch(u)')).toBe(0);
  });
});
