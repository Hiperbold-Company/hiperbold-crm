import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * TETO DE LEITURA: toda leitura por chave (`Authorization: Bearer dsk_…`) em
 * `app/api/v1` conta no teto de leitura (`tetoDeLeituraDoToken`,
 * `lib/api/auth-dual.ts`) — baldes próprios, separados da cota do `/api/mcp`.
 *
 * Irmã de `rotas-bearer-aplicam-teto-de-escrita.test.ts`. Lá o teto é chamado
 * rota a rota; aqui ele mora no CENTRO, e por isso a cerca cobra o centro e as
 * exceções, não a rota:
 *
 *  1. `resolveAuthDual` conta a leitura sozinho no ramo do token quando o
 *     método é GET/HEAD — rota nova que aceita chave em GET já nasce coberta.
 *  2. `autorizarAdministracao` dispensa essa contagem e conta ela mesma, na
 *     leitura, depois de recusar o token de agente.
 *  3. Toda dispensa (`tetoDeLeitura: false`) fora do `autorizarAdministracao`
 *     está na allowlist com motivo, e a requisição segue contada por outro teto.
 *  4. Quem valida a chave sem `resolveAuthDual` (`validateBearerToken(` direto
 *     numa rota) chama o par `tetoDeLeituraDoToken` + `return`.
 *
 * A varredura é VIVA: lê todo `.ts` (não-teste) de `app/api/v1/` e de `lib/`.
 * O comportamento (429 de verdade, sessão fora da conta) está provado em
 * `tests/unit/teto-de-leitura-por-chave-nas-rotas.test.ts`.
 */
const RAIZ = process.cwd();

function arquivos(dir: string, filtro: (rel: string) => boolean): string[] {
  return (readdirSync(path.join(RAIZ, dir), { recursive: true }) as string[])
    .map((rel) => path.posix.join(dir, rel.split(path.sep).join("/")))
    .filter((rel) => rel.endsWith(".ts") && !/\.test\.tsx?$/.test(rel) && filtro(rel))
    .sort();
}

const ler = (rel: string) => readFileSync(path.join(RAIZ, rel), "utf8");

const fontesDaApi = arquivos("app/api/v1", () => true);
const rotas = fontesDaApi.filter((rel) => path.posix.basename(rel) === "route.ts");
const fontesDeLib = arquivos("lib", () => true);

/** Trecho do handler GET (até o próximo `export` de função ou o fim do arquivo). */
function trechoDoGet(fonte: string): string | null {
  const m = /export async function (GET|HEAD)\b/.exec(fonte);
  if (!m) return null;
  const resto = fonte.slice(m.index + m[0].length);
  const fim = resto.search(/\nexport (async )?function /);
  return fim === -1 ? resto : resto.slice(0, fim);
}

/**
 * Dispensas do teto central. Chave = arquivo; valor = a marca do teto que conta
 * a mesma requisição no lugar dele, e o motivo.
 */
const DISPENSAS: Record<string, { marca: string; motivo: string }> = {
  "lib/api/auth-dual-admin.ts": {
    marca: "tetoDeLeituraDoToken(",
    motivo: "conta a leitura ele mesmo, depois de recusar o token de agente (que não gasta cota)",
  },
  "app/api/v1/contacts/[id]/avatar/route.ts": {
    marca: "tetoDeEscritaDoToken(",
    motivo: "o GET já conta no teto de escrita (balde `contacts`), cobrado pela cerca de escrita",
  },
};

/** Arquivos que chamam `validateBearerToken(` e estão fora da regra 4, com motivo. */
const VALIDAM_A_CHAVE_POR_OUTRO_CAMINHO: Record<string, string> = {
  "lib/mcp/auth.ts": "define o `validateBearerToken`",
  "lib/api/auth-dual.ts": "é o `resolveAuthDual`: a regra 1 cobre",
};

const PAR_DE_LEITURA =
  /const (\w+) = await tetoDeLeituraDoToken\([^;]+\);\s*if \(\1\) return [^;]*\1[^;]*;/;

const rotasComChaveNoGet = rotas.filter((rel) => {
  const fonte = ler(rel);
  const get = trechoDoGet(fonte);
  if (get === null) return false;
  return /resolveAuthDual\(|autorizarAdministracao\(|entradaDe\w+\(/.test(get) || fonte.includes("validateBearerToken(");
});

describe("leituras por chave passam pelo teto de leitura", () => {
  it("a varredura acha as rotas com chave no GET (controle de vacuidade)", () => {
    // Piso: contacts, contacts/[id]/avatar, agenda/tipos e prospecting quando a
    // cerca nasceu, mais as de administração. Rota nova não exige editar isto.
    expect(rotasComChaveNoGet.length).toBeGreaterThanOrEqual(4);
    for (const rel of [
      "app/api/v1/contacts/route.ts",
      "app/api/v1/agenda/tipos/route.ts",
      "app/api/v1/prospecting/route.ts",
    ]) {
      expect(rotasComChaveNoGet).toContain(rel);
    }
  });

  it("resolveAuthDual conta a leitura por padrão em GET/HEAD, no ramo do token", () => {
    const fonte = ler("lib/api/auth-dual.ts");
    expect(fonte).toMatch(/tetoDeLeitura \?\? \(req\.method === "GET" \|\| req\.method === "HEAD"\)/);
    // A contagem fica dentro do ramo do Bearer, antes do `return` do token.
    const ramoDoToken = fonte.slice(fonte.indexOf("if (extractBearer(authHeader))"), fonte.indexOf('via: "token"'));
    expect(ramoDoToken).toMatch(PAR_DE_LEITURA);
  });

  it("autorizarAdministracao conta a leitura quando não é escrita, e dispensa a do centro", () => {
    const fonte = ler("lib/api/auth-dual-admin.ts");
    expect(fonte).toContain("tetoDeLeitura: false");
    expect(fonte).toMatch(/\} else if \(authz\.via === "token"\) \{\s*const teto = await tetoDeLeituraDoToken\(/);
  });

  it("toda dispensa do teto central está na allowlist", () => {
    // Qualquer uso EXPLÍCITO da opção (não casa a declaração `tetoDeLeitura?:`).
    const comDispensa = [...fontesDaApi, ...fontesDeLib].filter((rel) => /\btetoDeLeitura\s*:/.test(ler(rel)));
    expect(comDispensa.sort()).toEqual(Object.keys(DISPENSAS).sort());
  });

  it.each(Object.entries(DISPENSAS))("%s dispensa e ainda conta por outro teto", (rel, { marca }) => {
    expect(ler(rel), `${rel}: a dispensa só vale com ${marca} no lugar`).toContain(`await ${marca}`);
  });

  it.each(
    [...fontesDaApi, ...fontesDeLib].filter(
      (rel) => ler(rel).includes("validateBearerToken(") && !(rel in VALIDAM_A_CHAVE_POR_OUTRO_CAMINHO),
    ),
  )("%s valida a chave direto e chama o par tetoDeLeituraDoToken + return", (rel) => {
    expect(ler(rel), `${rel}: falta \`const x = await tetoDeLeituraDoToken(...); if (x) return ...x...;\``).toMatch(
      PAR_DE_LEITURA,
    );
  });

  it.each(Object.keys(VALIDAM_A_CHAVE_POR_OUTRO_CAMINHO))("%s ainda valida a chave (allowlist viva)", (rel) => {
    expect(ler(rel)).toContain("validateBearerToken(");
  });
});
