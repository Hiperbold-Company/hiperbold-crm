import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * A LEITURA DA VITRINE E DO INCIDENTE NÃO AVALIA A REGRA DE ESCRITA
 * (migration 1092 do fork, porte da 9621 do oficial, #5422, fatia 8).
 *
 * No fork entra só `incidents`: `nuvemshop_products` tem outro desenho de policy
 * aqui (SELECT de membro e escrita por papel ou só do servidor, 0926/0932) e
 * ficou fora do porte. O nome do arquivo segue o do oficial.
 *
 * A policy de escrita de `incidents` era `for all`. `for all` vale também para SELECT, e as
 * permissivas somam por OR: todo `select` dessas tabelas avaliava
 * `fn_is_platform_admin_full()` — `security definer`, que não se expande e roda
 * UMA VEZ POR LINHA — antes do filtro da tela, para devolver zero linhas a quem
 * não é da organização. É o defeito que a 0553 consertou em
 * `catalog_products_write` e que as 9602, 9612–9615, 9619 e 9620 consertaram na IA, nas campanhas,
 * na agenda, na ficha do cliente, no financeiro, na administração do tenant e
 * no bloco do CRM.
 *
 * O que o conserto não pode mudar fica preso aqui:
 *   1. a tabela não tem policy para ALL, e a escrita é insert/update/delete
 *      com o nome que as cercas conferem preservado no UPDATE (`*_write`);
 *   2. o ALCANCE é idêntico por COMANDO, comparado LINHA A LINHA sobre as linhas
 *      semeadas — INSERT pelo WITH CHECK, UPDATE por USING+CHECK, DELETE pelo
 *      USING — e não por leitura do SQL. A leitura de antes era a policy de
 *      SELECT **somada por OR** com a `for all`; a de agora é só a de SELECT;
 *   3. o número de chamadas ao helper da escrita, CONTADO (não cronometrado), é
 *      zero com o conserto e volta a crescer por linha com a `for all` de volta.
 *
 * ─── A SONDA, e por que ela é `incidents` ────────────────────────────────────
 *
 * O teste de efeito precisa de uma tabela em que o termo de escrita sobreviva ao
 * planner. O oficial usava `nuvemshop_products`, que ficou fora do porte. Em
 * `incidents` a leitura é `fn_is_platform_admin()` e a escrita
 * `fn_is_platform_admin_full()`: para quem não é admin de plataforma a leitura é
 * falsa e, com a `for all` de volta, `_full` roda por linha. O contador mede SÓ
 * a `_full` — a função pura da leitura não entra na conta —, então o zero com o
 * conserto e as 300 com a `for all` falam da regra de escrita, não da leitura.
 *
 * ─── Os eixos da matriz ─────────────────────────────────────────────────────
 *
 * 7 papéis × 2 organizações (A e B) × 4 comandos. O eixo "ponto de dono" é
 * DEGENERADO nesta tabela, e isto foi medido nas colunas: ela não tem
 * `owner_user_id`/`assigned_to`/`created_by` na expressão da policy — o recorte
 * por dono da #2902 existe em `crm_tasks`, não aqui. Por isso cada linha
 * semeada é um ponto, e a matriz é 7 × 2 × 1 × 4 × 2 = 112 decisões por rodada.
 *
 * ─── Por que a comparação de alcance roda como `postgres` ───────────────────
 *
 * A comparação avalia o TEXTO da expressão sobre as linhas semeadas, então roda
 * sem RLS de propósito. Conectar como `postgres` na prova de CONTAGEM mediria
 * NADA (rolbypassrls = t); a contagem usa `authenticated`.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error(
    "TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)",
  );
}
const containerName: string = container;

/** Saída de dados do psql, sem as linhas de comando (`SET`, `BEGIN`, o JSON do claims…). */
function dados(script: string): string[] {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      containerName,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-tA",
      "-f",
      "-",
    ],
    { input: script, encoding: "utf8" },
  )
    .split("\n")
    .map((l) => l.trimEnd())
    .filter(
      (l) =>
        l !== "" &&
        !/^(SET|RESET|BEGIN|COMMIT|ROLLBACK|DO|INSERT 0 \d+|UPDATE \d+|DELETE \d+)$/.test(l) &&
        !l.startsWith('{"sub"'),
    );
}

function comoUsuario(userId: string, script: string): string[] {
  return dados(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    ${script}
  `);
}

function noBanco(script: string): string {
  return dados(`reset role;\n${script}`).at(-1) ?? "";
}

const ORG_A = "ffffffff-5422-8000-8000-0000000000aa";
const ORG_B = "ffffffff-5422-8000-8000-0000000000bb";
const ADMIN_A = "ffffffff-5422-8000-8000-0000000000a1";
const MANAGER_A = "ffffffff-5422-8000-8000-0000000000a2";
const AGENT_A = "ffffffff-5422-8000-8000-0000000000a3";
const VIEWER_A = "ffffffff-5422-8000-8000-0000000000a4";
const ADMIN_B = "ffffffff-5422-8000-8000-0000000000b1";
const FULL = "ffffffff-5422-8000-8000-0000000000f1";
const READONLY = "ffffffff-5422-8000-8000-0000000000f2";

const PAPEIS = [ADMIN_A, MANAGER_A, AGENT_A, VIEWER_A, ADMIN_B, FULL, READONLY];
/** 300 linhas: a chamada é por linha, e 300 não se confunde com ruído de arredondamento. */
const LINHAS = 300;

beforeAll(() => {
  dados(`
    insert into auth.users (id, email) values
      ('${ADMIN_A}',   'admin-5422h@invariant.test'),
      ('${MANAGER_A}', 'manager-5422h@invariant.test'),
      ('${AGENT_A}',   'agent-5422h@invariant.test'),
      ('${VIEWER_A}',  'viewer-5422h@invariant.test'),
      ('${ADMIN_B}',   'admin-b-5422h@invariant.test'),
      ('${FULL}',      'full-5422h@invariant.test'),
      ('${READONLY}',  'readonly-5422h@invariant.test')
    on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'loja-5422h-a', 'Loja 5422h A', 'Loja 5422h A'),
      ('${ORG_B}', 'loja-5422h-b', 'Loja 5422h B', 'Loja 5422h B')
    on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${ADMIN_A}',   '${ORG_A}', 'admin',   now()),
      ('${MANAGER_A}', '${ORG_A}', 'manager', now()),
      ('${AGENT_A}',   '${ORG_A}', 'agent',   now()),
      ('${VIEWER_A}',  '${ORG_A}', 'viewer',  now()),
      ('${ADMIN_B}',   '${ORG_B}', 'admin',   now())
    on conflict do nothing;
    delete from public.platform_admins where user_id in ('${FULL}', '${READONLY}');
    insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason) values
      ('${FULL}',     '${FULL}', 'full',             false, 'invariante 5422h loja'),
      ('${READONLY}', '${FULL}', 'support_readonly', false, 'invariante 5422h loja');

    -- O incidente: um da ORG_A, um da ORG_B e um SEM organização (a tabela é da
    -- plataforma e a coluna organization_id é nulável — o ponto que só o admin lê).
    delete from public.incidents where type like 'inv-5422h-%';
    insert into public.incidents (organization_id, type, severity) values
      ('${ORG_A}', 'inv-5422h-a', 'info'),
      ('${ORG_B}', 'inv-5422h-b', 'info'),
      (null,       'inv-5422h-p', 'info');

    -- As 300 da SONDA: incidentes da ORG_A, lidos por quem é admin da ORG_B.
    delete from public.incidents where type like 'sonda-5422h-%';
    insert into public.incidents (organization_id, type, severity)
      select '${ORG_A}', 'sonda-5422h-' || g, 'info'
        from generate_series(1, ${LINHAS}) g;
  `);
});

/** `qual` e `with_check` vivos de cada comando da tabela. */
const CATALOGO = new Map<string, Record<string, { usando: string; check: string }>>();

function policiesVivas(tabela: string): Record<string, { usando: string; check: string }> {
  const guardado = CATALOGO.get(tabela);
  if (guardado) return guardado;
  const mapa: Record<string, { usando: string; check: string }> = {};
  for (const linha of dados(`
    select cmd || E'\\t' || replace(coalesce(qual, ''), chr(10), ' ')
             || E'\\t' || replace(coalesce(with_check, ''), chr(10), ' ')
      from pg_policies
     where schemaname = 'public' and tablename = '${tabela}' and permissive = 'PERMISSIVE';
  `)) {
    const [cmd, usando, check] = linha.split("\t");
    if (!cmd) continue;
    mapa[cmd] = { usando: usando ?? "", check: check ?? "" };
  }
  CATALOGO.set(tabela, mapa);
  return mapa;
}

function decisao(tabela: string, cmd: string): string {
  const p = policiesVivas(tabela)[cmd];
  if (!p) throw new Error(`${tabela}: policy de ${cmd} não existe`);
  return cmd === "INSERT" ? p.check : p.usando;
}

/**
 * A escrita de antes, por tabela — a MESMA expressão no USING e no WITH CHECK do
 * `for all` que saiu (nas duas é `texto único`, não duas pontas diferentes).
 */
const ESCRITA_ANTIGA: Record<string, string> = {
  incidents: "(public.fn_is_platform_admin_full())",
};

/** A leitura de antes — a policy de SELECT não foi tocada. */
const LEITURA_ANTIGA: Record<string, string> = {
  incidents: "(public.fn_is_platform_admin())",
};

/**
 * O par (tabela, base do nome) da fatia no fork. `as const` é o conserto do
 * vermelho do #5455: sem ele o literal é `string[][]`, e desestruturar índice
 * de `string[]` com `noUncheckedIndexedAccess` dá `string | undefined` — que
 * não cabe em `tabela: string`. Tupla de tamanho fixo não tem índice "talvez
 * ausente", então a desestruturação continua `string`. O vitest não vê isto
 * (não typecheca); quem viu foi o `pnpm typecheck` do verify-parte (9).
 */
const PARES_DA_FATIA = [
  ["incidents", "incidents_admin"],
] as const;

const FATIA: ReadonlyArray<{
  tabela: string;
  nomes: { update: string; insert: string; delete: string };
}> = PARES_DA_FATIA.map(([tabela, base]) => ({
  tabela,
  nomes: { update: `${base}_write`, insert: `${base}_insert`, delete: `${base}_delete` },
}));

/**
 * Compara, sobre as linhas SEMEADAS de cada tabela, o que as policies VIVAS
 * decidem e o que as de antes decidiam — COMANDO a COMANDO, com a mesma divisão
 * do `for all` (INSERT pelo WITH CHECK, UPDATE por USING+CHECK, DELETE pelo
 * USING). A leitura de antes é a policy de SELECT somada por OR com a `for all`.
 * Roda como `postgres` de propósito: a expressão é avaliada, não a RLS.
 */
function divergenciasDeAlcance(): string[] {
  const ruins: string[] = [];
  for (const { tabela } of FATIA) {
    const vivas = policiesVivas(tabela);
    const antiga = ESCRITA_ANTIGA[tabela];
    const leituraAntiga = `(${LEITURA_ANTIGA[tabela]}) or (${antiga})`;
    if (vivas.ALL) ruins.push(`${tabela}: ainda tem policy para ALL`);
    for (const cmd of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
      if (!vivas[cmd]) ruins.push(`${tabela}: sem policy de ${cmd}`);
    }
    const leitura = decisao(tabela, "SELECT");
    const ins = decisao(tabela, "INSERT");
    const updViva = vivas.UPDATE;
    const upd = updViva ? `(${updViva.usando}) and (${updViva.check})` : "false";
    const del = decisao(tabela, "DELETE");
    // Um processo por PAPEL: cada `do` troca o JWT da sessão e cada linha
    // semeada devolve leitura + os três comandos, para o diff nomear quem divergiu.
    const consulta = (usuario: string) => `
      do $$ begin perform set_config('request.jwt.claims', '{"sub":"${usuario}"}', false); end $$;
      select '${usuario}|' || id::text
        || '|' || coalesce((${leitura}), false)::int || '|' || coalesce((${leituraAntiga}), false)::int
        || '|' || coalesce((${ins}), false)::int || '|' || coalesce((${antiga}), false)::int
        || '|' || coalesce((${upd}), false)::int || '|' || coalesce(((${antiga}) and (${antiga})), false)::int
        || '|' || coalesce((${del}), false)::int || '|' || coalesce((${antiga}), false)::int
        from public.${tabela};`;
    const linhas = dados(PAPEIS.map(consulta).join("\n"));
    if (linhas.length === 0) ruins.push(`${tabela}: nenhuma linha semeada (instrumento cego)`);
    for (const linha of linhas) {
      const [usuario, id, lv, la, i2, ia, u2, ua, d2, da] = linha.split("|");
      if (lv !== la) ruins.push(`${tabela} ${usuario} ${id}: SELECT vê ${lv}, antes via ${la}`);
      for (const [cmd, valor, antes] of [
        ["INSERT", i2, ia],
        ["UPDATE", u2, ua],
        ["DELETE", d2, da],
      ] as const) {
        if (valor !== antes) ruins.push(`${tabela} ${usuario} ${id} ${cmd}: ${valor} != ${antes}`);
      }
    }
  }
  return ruins;
}

/** Chamadas a um helper contadas pelo coletor — sem relógio no meio. */
function chamadasAposRodar(
  userId: string,
  consulta: string,
  funcao = "fn_is_platform_admin_full",
): number {
  dados(`
    set track_functions = 'all';
    select pg_stat_reset_single_function_counters(p.oid)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where p.proname = '${funcao}' and n.nspname = 'public';
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    ${consulta}
  `);
  let maior = 0;
  for (let i = 0; i < 10; i++) {
    maior = Math.max(
      maior,
      Number(
        noBanco(
          `select coalesce(sum(calls), 0) from pg_stat_user_functions where funcname = '${funcao}';`,
        ),
      ),
    );
    if (maior > 0) break;
  }
  return maior;
}

describe("1092 (porte da 9621) — a leitura do incidente não paga a regra de escrita", () => {
  it("incidents não tem policy para ALL, e a escrita é insert/update/delete", () => {
    const ruins: string[] = [];
    for (const { tabela, nomes } of FATIA) {
      if (policiesVivas(tabela).ALL) ruins.push(`${tabela}: ALL`);
      for (const [cmd, nome] of [
        ["INSERT", nomes.insert],
        ["UPDATE", nomes.update],
        ["DELETE", nomes.delete],
      ] as const) {
        const n = noBanco(
          `select count(*) from pg_policies where schemaname = 'public' and tablename = '${tabela}'
             and policyname = '${nome}' and cmd = '${cmd}';`,
        );
        if (n !== "1") ruins.push(`${tabela}: ${nome} cmd=${cmd} -> ${n}`);
      }
      for (const cmd of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
        if (!policiesVivas(tabela)[cmd]) ruins.push(`${tabela}: sem policy de ${cmd}`);
      }
    }
    expect(ruins).toEqual([]);
  });

  it("o plano da contagem, lido de fora da organização, não chama o helper da escrita", () => {
    for (const { tabela } of FATIA) {
      const plano = comoUsuario(
        ADMIN_B,
        `explain (costs off, verbose) select count(*) from public.${tabela} where organization_id = '${ORG_A}';`,
      ).join("\n");
      expect(plano, `${tabela}: plano sem RLS (controle positivo)`).toMatch(
        /fn_user_org_ids|fn_is_platform_admin/,
      );
      expect(plano, `${tabela}: a leitura ainda paga o _full da escrita`).not.toContain(
        "fn_is_platform_admin_full",
      );
    }
  });

  it("alcance igual: para todo papel, cada linha e cada comando decide como antes", () => {
    expect(divergenciasDeAlcance()).toEqual([]);
  }, 120_000);

  it("a CONTAGEM de chamadas ao helper da escrita é zero na leitura (300 linhas, sem cronômetro)", () => {
    // De DENTRO da organização o `OR` da leitura curto-circuita; quem paga o termo
    // de escrita é quem lê de FORA — a policy de leitura já disse não e o `for all`
    // ainda obriga a avaliar a regra de escrita, linha a linha, para 0 resultados.
    expect(
      chamadasAposRodar(
        ADMIN_B,
        `select count(*) from public.incidents where organization_id = '${ORG_A}';`,
      ),
    ).toBe(0);
  });

  it("SABOTAGEM: devolvida a for all, o contador acusa uma chamada por linha", () => {
    // A `for all` de volta, numa transação, medida pelo MESMO instrumento do caso
    // anterior — um zero por instrumento quebrado não passaria aqui. A sonda é
    // `incidents` lida por quem não é admin de plataforma: a leitura é
    // `fn_is_platform_admin()`, a escrita `_full`, e só a `_full` é contada.
    const ddl = `
      begin;
      drop policy if exists incidents_admin_write on public.incidents;
      create policy incidents_admin_write on public.incidents
        for all using (public.fn_is_platform_admin_full())
        with check (public.fn_is_platform_admin_full());
      set track_functions = 'all';
      select pg_stat_reset_single_function_counters(p.oid)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where p.proname = 'fn_is_platform_admin_full' and n.nspname = 'public';
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${ADMIN_B}"}', false);
      select 'L:' || count(*) from public.incidents where organization_id = '${ORG_A}';
      select 'X:' || pg_stat_get_xact_function_calls(p.oid)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where p.proname = 'fn_is_platform_admin_full' and n.nspname = 'public';
      rollback;`;
    const saida = dados(ddl);
    // Nenhuma linha visível (a sonda é de fora), mas as 300 foram qualificadas.
    expect(saida.find((l) => l.startsWith("L:"))).toBe("L:0");
    const naTransacao = Number(saida.find((l) => l.startsWith("X:"))?.slice(2) ?? 0);
    let coletor = 0;
    for (let i = 0; i < 10; i++) {
      coletor = Math.max(
        coletor,
        Number(
          noBanco(
            `select coalesce(sum(calls), 0) from pg_stat_user_functions where funcname = 'fn_is_platform_admin_full';`,
          ),
        ),
      );
      if (coletor > 0) break;
    }
    expect(
      Math.max(naTransacao, coletor),
      `chamadas por linha com a for all de volta (xact=${naTransacao}, coletor=${coletor})`,
    ).toBeGreaterThanOrEqual(LINHAS);
  });
});
