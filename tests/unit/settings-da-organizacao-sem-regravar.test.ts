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
 * `.upsert(` no mesmo comando, e olha só o NÍVEL DE CIMA do argumento:
 *   - `settings`: chave `settings` no literal (`{ settings: x }`,
 *     `{ settings, ...colunas }`, `{ "settings": x }`); reprova sempre — não há
 *     allowlist para este tipo;
 *   - `settings-cas`: a mesma chave, mas o MESMO comando tem `.eq("settings"` ou
 *     `.filter("settings"` (compare-and-set do documento inteiro: escrita
 *     concorrente vira erro, nunca perda). Só passa pela allowlist;
 *   - `opaco`: argumento que não é literal (variável, chamada, `as never`), ou
 *     literal com espalhamento (`{ ...patch }`) ou chave calculada (`[k]: v`) no
 *     nível de cima — o regex não enxerga o que vai junto, então falha fechado e
 *     só passa com motivo na allowlist. `interface_settings` e
 *     `{ onboarding_state: { ...settings } }` (aninhado) não contam.
 * A allowlist conta OCORRÊNCIAS por arquivo e tipo: um segundo escritor no
 * mesmo arquivo reprova, e entrada com contagem maior que a achada também (a
 * allowlist só encolhe).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = path.resolve(__dirname, "../..");
const PASTAS = ["app", "lib", "workers", "hooks", "components"];

type Tipo = "settings" | "settings-cas" | "opaco";
interface Achado {
  arquivo: string;
  linha: number;
  tipo: Tipo;
}

/**
 * Exceções legítimas, com o motivo e QUANTAS ocorrências do tipo o arquivo
 * tem. Chave: `<arquivo>#<tipo>`; `#settings` nunca entra (ver o teste).
 */
const ALLOWLIST: Record<string, { n: number; motivo: string }> = {
  // --- regrava `settings`, mas com compare-and-set do documento inteiro ---
  "app/api/v1/settings/agenda-apresentacao/route.ts#settings-cas": {
    n: 1,
    motivo:
      "CAS: o UPDATE só casa se o settings ainda for o que foi lido (`.filter('settings','eq', ...)`); escrita concorrente vira 409, nunca perda",
  },
  "app/actions/settings/definirTranscreverAudios.ts#settings-cas": {
    n: 1,
    motivo: "CAS: `.eq('settings', JSON.stringify(atual))`; escrita concorrente vira erro de 'a configuração mudou', nunca perda",
  },
  "app/actions/settings/definirAvisoDeTransferencia.ts#settings-cas": {
    n: 1,
    motivo: "CAS: `.eq('settings', JSON.stringify(atual))`; escrita concorrente vira erro de 'a configuração mudou', nunca perda",
  },
  "app/actions/settings/definirNomeInformado.ts#settings-cas": {
    n: 1,
    motivo: "CAS: `.eq('settings', JSON.stringify(atual))`; escrita concorrente vira erro de 'a configuração mudou', nunca perda",
  },
  // --- argumento opaco que NÃO leva `settings` ---
  "app/actions/settings/atualizarLembreteDeCasoParado.ts#opaco": {
    n: 1,
    motivo: "`novo` só tem as colunas lembrete_caso_ligado/intervalo_horas/teto",
  },
  "app/actions/onboarding/_shared.ts#opaco": {
    n: 2,
    motivo: "as duas gravações (com e sem `.is('onboarded_at', null)`) usam o mesmo `update`, que só tem onboarding_state, display_name e timezone",
  },
  "lib/organizacao/configuracao.ts#opaco": {
    n: 1,
    motivo: "`patch` só recebe colunas de COLUNAS_DA_EMPRESA (display_name, cnpj, timezone…), nunca settings",
  },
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
/** `settings` (nua ou entre aspas) como chave ou atalho no nível de cima. */
const CHAVE_SETTINGS = /^(?:settings|(["'`])settings\1)\s*(?::|$)/;
/** Compare-and-set do documento inteiro no mesmo comando. */
const CAS_DE_SETTINGS = /\.(?:eq|filter)\(\s*["'`]settings["'`]/;

/**
 * Pedaços do NÍVEL DE CIMA de um literal de objeto (o texto entre as chaves),
 * separados por vírgula; o que está dentro de (), [], {} aninhados ou de
 * strings não conta.
 */
function membrosDoTopo(corpo: string): string[] {
  const membros: string[] = [];
  let nivel = 0;
  let atual = "";
  for (let i = 0; i < corpo.length; i++) {
    const c = corpo[i]!;
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < corpo.length && corpo[j] !== c) j += corpo[j] === "\\" ? 2 : 1;
      atual += corpo.slice(i, j + 1);
      i = j;
      continue;
    }
    // Comentário fora de string não é membro: `display_name: n, // nome`.
    if (c === "/" && corpo[i + 1] === "/") {
      const nl = corpo.indexOf("\n", i);
      i = nl < 0 ? corpo.length : nl;
      continue;
    }
    if (c === "/" && corpo[i + 1] === "*") {
      const fimDoBloco = corpo.indexOf("*/", i + 2);
      i = fimDoBloco < 0 ? corpo.length : fimDoBloco + 1;
      continue;
    }
    if ("([{".includes(c)) nivel++;
    else if (")]}".includes(c)) nivel--;
    if (c === "," && nivel === 0) {
      membros.push(atual.trim());
      atual = "";
      continue;
    }
    atual += c;
  }
  if (atual.trim()) membros.push(atual.trim());
  return membros;
}

/**
 * O comando pode continuar no statement SEGUINTE quando o construtor vai para
 * uma variável (`let q = db.from("organizations").update(...)...;` e depois
 * `q = q.filter("settings", ...)`): devolve esse statement só se ele reatribui
 * ou continua a MESMA variável. Fora disso, nada.
 */
function continuacaoDoConstrutor(texto: string, inicio: number, fim: number): string {
  if (fim < 0) return "";
  const nome = /(?:let|const|var)\s+([\w$]+)\s*=\s*(?:await\s+)?[\w$.]*\s*$/.exec(texto.slice(Math.max(0, inicio - 200), inicio))?.[1];
  if (!nome) return "";
  const proximoFim = texto.indexOf(";", fim + 1);
  const proximo = texto.slice(fim + 1, proximoFim < 0 ? undefined : proximoFim).trim();
  return proximo.startsWith(`${nome} =`) || proximo.startsWith(`${nome}.`) ? proximo : "";
}

/** Classifica o argumento do `.update(`/`.upsert(`; `null` = não leva settings. */
function classificar(argumentos: string, comando: string): Tipo | null {
  // Só o PRIMEIRO argumento é a linha gravada (`upsert(linha, { onConflict })`).
  const arg = membrosDoTopo(argumentos)[0] ?? "";
  if (!arg.startsWith("{") || !arg.endsWith("}")) return "opaco";
  const membros = membrosDoTopo(arg.slice(1, -1));
  if (membros.some((m) => CHAVE_SETTINGS.test(m))) {
    return CAS_DE_SETTINGS.test(comando) ? "settings-cas" : "settings";
  }
  // Espalhamento, chave calculada ou qualquer membro que não seja `chave`,
  // `chave: valor` ou `"chave": valor`: o que vai junto não é visível daqui.
  const MEMBRO_SIMPLES = /^(?:[\w$]+|(["'`])[\w$]+\1)\s*(?::[\s\S]*)?$/;
  if (membros.some((m) => !MEMBRO_SIMPLES.test(m))) return "opaco";
  return null;
}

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
    // Falha fechada: variável, `x as never`, chamada, espalhamento — opaco.
    const tipo = classificar(arg, comando + continuacaoDoConstrutor(texto, m.index, fim));
    if (tipo) achados.push({ arquivo, linha, tipo });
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
    // Formas novas (achado do auditor):
    // espalhamento no nível de cima é opaco, mesmo com outras chaves literais;
    expect(tipos(`await admin.from("organizations").update({ ...patch }).eq("id", id);`)).toEqual(["opaco"]);
    expect(tipos(`await admin.from("organizations").update({ display_name: n, ...resto }).eq("id", id);`)).toEqual([
      "opaco",
    ]);
    // chave entre aspas e chave calculada;
    expect(tipos(`await admin.from("organizations").update({ "settings": novo }).eq("id", id);`)).toEqual(["settings"]);
    expect(tipos(`await admin.from("organizations").update({ 'settings': novo }).eq("id", id);`)).toEqual(["settings"]);
    expect(tipos(`await admin.from("organizations").update({ [coluna]: novo }).eq("id", id);`)).toEqual(["opaco"]);
    // compare-and-set só conta no MESMO comando;
    expect(
      tipos(`await admin.from("organizations").update({ settings: novo }).eq("id", id).eq("settings", JSON.stringify(atual));`),
    ).toEqual(["settings-cas"]);
    expect(
      tipos(`await admin.from("organizations").update({ settings: novo }).eq("id", id).filter("settings", "eq", txt);`),
    ).toEqual(["settings-cas"]);
    expect(
      tipos(
        `const a = await admin.from("organizations").select("settings").eq("settings", x);\n` +
          `await admin.from("organizations").update({ settings: novo }).eq("id", id);`,
      ),
    ).toEqual(["settings"]);
    // comentário de fim de linha antes da chave não a esconde;
    expect(
      tipos(`await admin.from("organizations").update({\n  display_name: n, // nome\n  settings: novo,\n}).eq("id", id);`),
    ).toEqual(["settings"]);
    expect(
      tipos(`await admin.from("organizations").update({ display_name: n, /* x */ settings: novo }).eq("id", id);`),
    ).toEqual(["settings"]);
    // dois escritores no mesmo arquivo: cada um classificado pelo PRÓPRIO comando;
    expect(
      tipos(
        `await admin.from("organizations").update({ settings: a }).eq("id", id).eq("settings", x);\n` +
          `await admin.from("organizations").update({ settings: b }).eq("id", id);`,
      ),
    ).toEqual(["settings-cas", "settings"]);
    // o construtor numa variável e o CAS no statement seguinte, na MESMA variável;
    expect(
      tipos(
        `let q = db.from("organizations").update({ settings: novo }).eq("id", id);\n` +
          `q = q.filter("settings", "eq", JSON.stringify(atual));`,
      ),
    ).toEqual(["settings-cas"]);
    expect(
      tipos(
        `let q = db.from("organizations").update({ settings: novo }).eq("id", id);\n` +
          `outra = outra.filter("settings", "eq", JSON.stringify(atual));`,
      ),
    ).toEqual(["settings"]);
    // literal só com colunas comuns, e string com vírgula ou chave dentro, não contam.
    expect(tipos(`await admin.from("organizations").update({ display_name: "a, settings: b" }).eq("id", id);`)).toEqual([]);
    expect(tipos(`await admin.from("organizations").update({ timezone: tz, cnpj }).eq("id", id);`)).toEqual([]);
    expect(tipos(`await admin.from("organizations").upsert({ id, timezone: tz }, { onConflict: "id" });`)).toEqual([]);
    expect(tipos(`await admin.from("organizations").upsert({ id, settings }, { onConflict: "id" });`)).toEqual(["settings"]);
  });

  it("controle: a contagem por ocorrência pega o segundo escritor no mesmo arquivo", () => {
    const src =
      `await admin.from("organizations").update(patch).eq("id", id);\n` +
      `await admin.from("organizations").update(outro).eq("id", id);`;
    expect(varrer("x.ts", src).filter((a) => a.tipo === "opaco")).toHaveLength(2);
  });

  const contagem = new Map<string, Achado[]>();
  for (const a of achados) {
    const chave = `${a.arquivo}#${a.tipo}`;
    contagem.set(chave, [...(contagem.get(chave) ?? []), a]);
  }

  it("regravar settings sem compare-and-set não tem allowlist", () => {
    expect(Object.keys(ALLOWLIST).filter((k) => k.endsWith("#settings"))).toEqual([]);
  });

  it("nenhum arquivo regrava settings além do que a allowlist conta", () => {
    const fora: string[] = [];
    for (const [chave, lista] of contagem) {
      const permitido = ALLOWLIST[chave]?.n ?? 0;
      if (lista.length > permitido) {
        fora.push(`${chave}: ${lista.length} ocorrência(s), allowlist ${permitido} — linhas ${lista.map((a) => a.linha).join(", ")}`);
      }
    }
    expect(
      fora,
      "Grave a chave com atualizarSettingDaOrganizacao ou, para várias de uma vez, " +
        "atualizarSettingsDaOrganizacaoEmLote (lib/organizations/atualizar-setting.ts). " +
        "Argumento opaco que não leva settings: allowlist com motivo e contagem.",
    ).toEqual([]);
  });

  it("a allowlist só encolhe: toda entrada conta exatamente o que existe", () => {
    const sobrando = Object.entries(ALLOWLIST)
      .filter(([chave, { n }]) => (contagem.get(chave)?.length ?? 0) !== n)
      .map(([chave, { n }]) => `${chave}: allowlist ${n}, achadas ${contagem.get(chave)?.length ?? 0}`);
    expect(sobrando).toEqual([]);
  });
});
