/**
 * A lista de acesso antecipado (ids de empresas) não vai ao navegador.
 *
 * Ela mora em `lib/hiperbold/acesso-antecipado.ts`, com `import "server-only"`, e o
 * arquivo compartilhado `lib/hiperbold/funcoes-ocultas.ts` (importado por componentes
 * "use client") não a carrega mais.
 *
 * SABOTAGEM: devolver `ACESSO_ANTECIPADO` para `funcoes-ocultas.ts`, tirar o
 * `server-only` do módulo novo ou importá-lo num arquivo "use client" deixa esta
 * cerca vermelha.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = path.resolve(__dirname, "../..");
const ler = (rel: string) => readFileSync(path.join(RAIZ, rel), "utf8");

function arquivosDoProduto(): string[] {
  const saida: string[] = [];
  const andar = (rel: string) => {
    for (const e of readdirSync(path.join(RAIZ, rel), { withFileTypes: true })) {
      const filho = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && !e.name.startsWith(".")) andar(filho);
      } else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) saida.push(filho);
    }
  };
  for (const raiz of ["app", "components", "hooks", "lib"]) andar(raiz);
  return saida;
}

describe("acesso antecipado só no servidor", () => {
  it("o módulo novo declara server-only", () => {
    expect(ler("lib/hiperbold/acesso-antecipado.ts")).toMatch(/^import "server-only";/m);
  });

  it("o arquivo compartilhado não tem mais a lista nem as funções que a leem", () => {
    const compartilhado = ler("lib/hiperbold/funcoes-ocultas.ts");
    expect(compartilhado).not.toMatch(/const ACESSO_ANTECIPADO/);
    expect(compartilhado).not.toMatch(/export function (acessoAntecipado|funcaoVisivel)/);
    expect(compartilhado).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  });

  it("nenhum arquivo \"use client\" importa o módulo de acesso antecipado", () => {
    const infratores = arquivosDoProduto().filter((f) => {
      const texto = ler(f);
      return /^["']use client["']/m.test(texto) && texto.includes("@/lib/hiperbold/acesso-antecipado");
    });
    expect(infratores).toEqual([]);
  });
});
