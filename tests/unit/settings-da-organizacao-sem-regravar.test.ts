/**
 * Cerca do D-132 (achado N4 da reauditoria): ninguém regrava o
 * `organizations.settings` inteiro.
 *
 * `settings` é um jsonb com muitos donos. Ler o objeto, trocar a própria chave
 * e regravá-lo inteiro perde, numa escrita simultânea, a chave que outro dono
 * acabou de salvar — e uma delas é `campos_excluidos_fora_da_ia`: perdida, um
 * campo excluído volta a chegar à IA (LGPD). O caminho certo é
 * `atualizarSettingDaOrganizacao` (`lib/organizations/atualizar-setting.ts`),
 * que grava UMA chave pela função do banco, com a linha travada.
 *
 * A cerca varre `app/`, `lib/`, `workers/`, `hooks/` e `components/` (não
 * uma lista fixa) atrás de `.from("organizations")` seguido de `.update(` ou
 * `.upsert(` no mesmo comando, e reprova:
 *   - argumento literal com a chave `settings` (`{ settings: x }`,
 *     `{ settings, ...colunas }`); `interface_settings` e `...settings` não contam;
 *   - argumento opaco (uma variável): o regex não enxerga o conteúdo, então só
 *     passa com motivo escrito na allowlist.
 * A allowlist só encolhe: entrada que não acha mais o que justifica reprova.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = path.resolve(__dirname, "../..");
const PASTAS = ["app", "lib", "workers", "hooks", "components"];

type Tipo = "settings" | "opaco";
interface Achado {
  arquivo: string;
  linha: number;
  tipo: Tipo;
}

/** Exceções legítimas, com o motivo. Chave: `<arquivo>#<tipo>`. */
const ALLOWLIST: Record<string, string> = {
  // --- regrava `settings`, mas com compare-and-set do documento inteiro ---
  "app/api/v1/settings/agenda-apresentacao/route.ts#settings":
    "CAS: o UPDATE só casa se o settings ainda for o que foi lido (`.filter('settings','eq', ...)`); escrita concorrente vira 409, nunca perda",
  "app/actions/settings/definirTranscreverAudios.ts#settings":
    "CAS: `.eq('settings', JSON.stringify(atual))`; escrita concorrente vira erro de 'a configuração mudou', nunca perda",
  "app/actions/settings/definirAvisoDeTransferencia.ts#settings":
    "CAS: `.eq('settings', JSON.stringify(atual))`; escrita concorrente vira erro de 'a configuração mudou', nunca perda",
  "app/actions/settings/definirNomeInformado.ts#settings":
    "CAS: `.eq('settings', JSON.stringify(atual))`; escrita concorrente vira erro de 'a configuração mudou', nunca perda",
  // --- pendente: precisa de função de banco própria ---
  "app/actions/settings/definirServidorMcpExterno.ts#settings":
    "grava o bolso do MCP externo no settings e a chave CIFRADA em colunas no MESMO UPDATE; separar deixaria um meio-estado com endpoint e chave desencontrados (chave de um ERP enviada a outro endereço). Só platform admin chega aqui. Converter pede uma função que grave as duas coisas juntas (débito)",
  // --- argumento opaco que NÃO leva `settings` ---
  "app/actions/settings/atualizarLembreteDeCasoParado.ts#opaco":
    "`novo` só tem as colunas lembrete_caso_ligado/intervalo_horas/teto",
  "app/actions/onboarding/_shared.ts#opaco":
    "`update` só tem onboarding_state, display_name e timezone",
  "lib/organizacao/configuracao.ts#opaco":
    "`patch` só recebe colunas de COLUNAS_DA_EMPRESA (display_name, cnpj, timezone…), nunca settings",
};

function listarFontes(pasta: string): string[] {
  const abs = path.join(RAIZ, pasta);
  let entradas: string[];
  try {
    entradas = readdirSync(abs);
  } catch {
    return [];
  }
  const saida: string[] = [];
  for (const nome of entradas) {
    if (nome === "node_modules" || nome.startsWith(".")) continue;
    const rel = path.join(pasta, nome);
    const st = statSync(path.join(RAIZ, rel));
    if (st.isDirectory()) saida.push(...listarFontes(rel));
    else if (/\.(ts|tsx)$/.test(nome) && !/\.(test|spec)\.tsx?$/.test(nome)) saida.push(rel);
  }
  return saida;
}

/** Texto entre o `(` em `inicio` e o `)` que o fecha. */
function argumento(texto: string, inicio: number): string {
  let nivel = 0;
  for (let i = inicio; i < texto.length; i++) {
    const c = texto[i];
    if (c === "(") nivel++;
    else if (c === ")") {
      nivel--;
      if (nivel === 0) return texto.slice(inicio + 1, i);
    }
  }
  return texto.slice(inicio + 1);
}

const DE_ORGANIZACOES = /\.from\(\s*["'`]organizations["'`]\s*\)/g;
const CHAVE_SETTINGS = /(?<![\w$.])settings\s*(?:[:,}]|$)/;

/** Achados de um arquivo; usada também pelo caso de controle. */
function semComentarios(texto: string): string {
  // Comentário de bloco e linha que começa com `//` viram espaço (as quebras
  // de linha ficam, para o número da linha valer): prosa não é escrita.
  const branco = (m: string) => m.replace(/[^\n]/g, " ");
  return texto.replace(/\/\*[\s\S]*?\*\//g, branco).replace(/^\s*\/\/.*$/gm, branco);
}

function varrer(arquivo: string, bruto: string): Achado[] {
  const texto = semComentarios(bruto);
  const achados: Achado[] = [];
  for (const m of texto.matchAll(DE_ORGANIZACOES)) {
    const depois = m.index + m[0].length;
    const fim = texto.indexOf(";", depois);
    const comando = texto.slice(depois, fim < 0 ? undefined : fim);
    const escrita = /\.(?:update|upsert)\(/.exec(comando);
    if (!escrita) continue;
    const arg = argumento(comando, escrita.index + escrita[0].length - 1).trim();
    const linha = texto.slice(0, m.index).split("\n").length;
    if (arg.startsWith("{")) {
      if (CHAVE_SETTINGS.test(arg)) achados.push({ arquivo, linha, tipo: "settings" });
    } else {
      // Falha fechada: variável, `x as never`, chamada — tudo que não é literal é opaco.
      achados.push({ arquivo, linha, tipo: "opaco" });
    }
  }
  return achados;
}

function varrerRepositorio(): { achados: Achado[]; escritores: number } {
  const achados: Achado[] = [];
  let escritores = 0;
  for (const pasta of PASTAS) {
    for (const arquivo of listarFontes(pasta)) {
      const texto = semComentarios(readFileSync(path.join(RAIZ, arquivo), "utf8"));
      for (const m of texto.matchAll(DE_ORGANIZACOES)) {
        const resto = texto.slice(m.index + m[0].length);
        const fim = resto.indexOf(";");
        if (/\.(?:update|upsert)\(/.test(fim < 0 ? resto : resto.slice(0, fim))) escritores++;
      }
      achados.push(...varrer(arquivo.split(path.sep).join("/"), texto));
    }
  }
  return { achados, escritores };
}

describe("organizations.settings não é regravado inteiro (D-132)", () => {
  const { achados, escritores } = varrerRepositorio();

  it("a varredura mede alguma coisa", () => {
    // Sem isto a cerca ficaria verde lendo a pasta errada.
    expect(escritores).toBeGreaterThan(5);
  });

  it("controle: o detector acusa as formas do defeito e ignora as que não são", () => {
    const tipos = (src: string) => varrer("x.ts", src).map((a) => a.tipo);
    expect(tipos(`await admin.from("organizations").update({ settings: novo }).eq("id", id);`)).toEqual(["settings"]);
    expect(tipos(`await admin.from('organizations')\n  .update({ settings, ...colunas })\n  .eq('id', id);`)).toEqual([
      "settings",
    ]);
    expect(tipos(`await db.from("organizations").update({ settings: { ...atual, x: 1 } }).eq("id", id);`)).toEqual([
      "settings",
    ]);
    expect(tipos(`await admin.from("organizations").update(patch).eq("id", id);`)).toEqual(["opaco"]);
    expect(tipos(`await admin.from("organizations").update({ interface_settings: novo }).eq("id", id);`)).toEqual([]);
    expect(tipos(`await admin.from("organizations").update({ onboarding_state: { ...settings } }).eq("id", id);`)).toEqual(
      [],
    );
    expect(tipos(`await admin.from("organizations").select("settings").eq("id", id);`)).toEqual([]);
    expect(tipos(`await admin.from("organizations").update(montar(x) as never).eq("id", id);`)).toEqual(["opaco"]);
    expect(tipos(`/**\n * Nunca \`.from("organizations").update(...)\` aqui.\n */`)).toEqual([]);
  });

  it("nenhum arquivo regrava settings fora da allowlist", () => {
    const fora = achados
      .filter((a) => !(`${a.arquivo}#${a.tipo}` in ALLOWLIST))
      .map((a) => `${a.arquivo}:${a.linha} (${a.tipo})`);
    expect(
      fora,
      "Grave a chave com atualizarSettingDaOrganizacao (lib/organizations/atualizar-setting.ts). " +
        "Argumento opaco que não leva settings: allowlist com motivo.",
    ).toEqual([]);
  });

  it("a allowlist só encolhe: toda entrada ainda justifica um achado", () => {
    const vistos = new Set(achados.map((a) => `${a.arquivo}#${a.tipo}`));
    const mortas = Object.keys(ALLOWLIST).filter((k) => !vistos.has(k));
    expect(mortas).toEqual([]);
  });
});
