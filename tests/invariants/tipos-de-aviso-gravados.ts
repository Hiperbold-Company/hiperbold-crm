/**
 * Os `ref_kind` que alguém de fato GRAVA em `agent_inbox_items`: no TypeScript e nas funções instaladas no banco.
 *
 * O tipo que ninguém classificou some para o atendente (policy da migration 1316), e nem todo tipo
 * gravado tem destino na Central: foi assim que `catalog_feed_source` ficou de fora da primeira lista.
 *
 * O ponto de gravação que a varredura não sabe ler sai em `semLeitura`, e o invariante reprova.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { sql } from "./gov-helpers";

type Achado = { tipos: string[]; semLeitura: string[] };

const RAIZ = process.cwd();
/**
 * SQL com parâmetro que a varredura não resolve sozinha: o que cada arquivo passa ali. Vazio = repassa o que
 * recebe, e quem escolhe é lido no ponto da chamada (`refKind: "..."`).
 */
const PASSAM_POR_PARAMETRO: Record<string, string[]> = {
  "lib/agent-engine/db/repository.ts": [],
  "lib/wacalls/events-bridge.ts": ["contact"],
};

function arquivosTs(pasta: string): string[] {
  return readdirSync(join(RAIZ, pasta), { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name))
    .map((e) => relative(RAIZ, join(e.parentPath, e.name)));
}

const semComentarios = (fonte: string) =>
  fonte.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|\s)(\/\/|--\s).*$/gm, "$1");

/** Separa por vírgula de topo, respeitando parênteses e aspas; para em `fim` ou no parêntese que fecha. */
function expressoes(texto: string, fim: RegExp): string[] {
  const partes: string[] = [];
  let atual = "";
  let nivel = 0;
  let aspas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i]!;
    if (c === "'") aspas = !aspas;
    if (!aspas) {
      if (c === "(") nivel++;
      if (c === ")" && --nivel < 0) break;
      if (nivel === 0 && fim.test(texto.slice(i))) break;
      if (nivel === 0 && c === ",") {
        partes.push(atual.trim());
        atual = "";
        continue;
      }
    }
    atual += c;
  }
  return [...partes, atual.trim()];
}

/** A expressão que cada `insert into agent_inbox_items (...)` deste texto grava em `ref_kind`. */
function refKindDosInserts(texto: string): string[] {
  const achadas: string[] = [];
  const insert = /insert\s+into\s+(?:public\.)?agent_inbox_items\s*(?:as\s+\w+\s*)?\(([^)]*)\)\s*(values\s*\(|select\s)/gi;
  for (const m of texto.matchAll(insert)) {
    const posicao = m[1]!.split(",").map((c) => c.trim()).indexOf("ref_kind");
    if (posicao < 0) continue;
    const resto = texto.slice(m.index + m[0].length);
    achadas.push(expressoes(resto, /^\s(from|where|on\s+conflict|returning)\s/i)[posicao] ?? "(sem expressão)");
  }
  return achadas;
}

const literais = (expressao: string) => [...expressao.matchAll(/["']([a-z][a-z_]*)["']/g)].map((m) => m[1]!);

export function tiposDeAvisoGravadosNoBanco(): Achado {
  const corpos = JSON.parse(
    sql(`select coalesce(json_agg(json_build_object('nome', p.proname, 'corpo', p.prosrc)), '[]')
           from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosrc ~* 'into\\s+(public\\.)?agent_inbox_items';`),
  ) as Array<{ nome: string; corpo: string }>;
  const tipos = new Set<string>();
  const semLeitura: string[] = [];
  for (const { nome, corpo } of corpos) {
    for (const expressao of refKindDosInserts(semComentarios(corpo))) {
      const achados = literais(expressao);
      achados.forEach((t) => tipos.add(t));
      if (achados.length === 0 && !/^null\b/i.test(expressao)) semLeitura.push(`${nome}: ${expressao}`);
    }
  }
  return { tipos: [...tipos].sort(), semLeitura };
}

export function tiposDeAvisoGravadosNoCodigo(): Achado {
  const fontes = ["app", "lib", "workers"]
    .flatMap(arquivosTs)
    .filter((a) => a !== "lib/database.types.ts")
    .map((arquivo) => ({ arquivo, texto: semComentarios(readFileSync(join(RAIZ, arquivo), "utf8")) }));

  const constantes = new Map<string, string>();
  for (const { texto } of fontes) {
    for (const m of texto.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*REF[A-Z0-9_]*|REF[A-Z0-9_]*)\s*(?::[^=\n]+)?=\s*["']([a-z][a-z_]*)["']/g)) {
      constantes.set(m[1]!, m[2]!);
    }
  }

  const tipos = new Set<string>();
  const semLeitura: string[] = [];
  for (const { arquivo, texto } of fontes) {
    const constantesUsadas = [...constantes].filter(([nome]) => new RegExp(`\\b${nome}\\b`).test(texto));

    // Objeto: `ref_kind: ...` (PostgREST) e `refKind: ...` (os ajudantes do motor).
    for (const m of texto.matchAll(/\b(?:ref_kind|refKind)\s*:\s*([^,;\n}]+)/g)) {
      const expressao = m[1]!.trim();
      const achados = [
        ...literais(expressao),
        ...constantesUsadas.filter(([nome]) => new RegExp(`\\b${nome}\\b`).test(expressao)).map(([, valor]) => valor),
      ];
      achados.forEach((t) => tipos.add(t));
      // Anotação de tipo, nulo e repasse de um campo do mesmo nome não escolhem valor nenhum.
      if (achados.length === 0 && !/^(string|null)\b|\.(ref_kind|refKind)\b/.test(expressao)) {
        semLeitura.push(`${arquivo}: ${expressao}`);
      }
    }

    // SQL cru: o valor é literal, uma constante deste arquivo passada como parâmetro ou um repasse.
    for (const expressao of refKindDosInserts(texto)) {
      const achados = literais(expressao);
      achados.forEach((t) => tipos.add(t));
      const parametro = /^\$\d+|^'?\$\{/.test(expressao);
      if (parametro) {
        constantesUsadas.forEach(([, valor]) => tipos.add(valor));
        PASSAM_POR_PARAMETRO[arquivo]?.forEach((t) => tipos.add(t));
      }
      const lido =
        achados.length > 0 ||
        /^null\b/i.test(expressao) ||
        (parametro && (constantesUsadas.length > 0 || arquivo in PASSAM_POR_PARAMETRO || /\.(ref_kind|refKind)\}/.test(expressao)));
      if (!lido) semLeitura.push(`${arquivo}: ${expressao}`);
    }
  }
  return { tipos: [...tipos].sort(), semLeitura };
}
