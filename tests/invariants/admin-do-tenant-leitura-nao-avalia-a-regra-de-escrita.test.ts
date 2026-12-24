import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * A LEITURA DO BLOCO DE ADMINISTRAÇÃO DO TENANT NÃO AVALIA A REGRA DE ESCRITA
 * (migration 1095 do fork, porte da 9619 do oficial, #5422, fatia 6).
 *
 * No fork `api_tokens` fica FORA: só o servidor escreve nela (0962), sem policy
 * de escrita para a sessão (`api-tokens-so-o-servidor-escreve`). Entram as 4 abaixo.
 *
 * As policies de escrita de `tenant_integrations`,
 * `webhook_sources`, `org_guardrail_layers` e `org_voice_calls` não declaravam
 * `for`, logo eram `for all`. `for all` vale também para SELECT, e as
 * permissivas somam por OR: todo `select` dessas tabelas avaliava
 * `fn_is_platform_admin_full()` — `security definer`, com a régua de sessão da
 * 0747/0757 dentro, que não se expande e é avaliada UMA VEZ POR LINHA — antes
 * do filtro da tela. É o defeito que a 0553 consertou em
 * `catalog_products_write`, que a 9602 consertou nas 11 tabelas de IA, que a
 * 9612 consertou nas 5 de campanha, que a 9613 consertou nas 3 da agenda, que a
 * 9614 consertou na ficha do cliente e no tenant e que a 9615 consertou no
 * financeiro.
 *
 * O que o conserto não pode mudar fica preso aqui:
 *   1. nenhuma das 4 tem policy para ALL, e a escrita é insert/update/delete
 *      com o nome que as cercas de plataforma conferem (`*_write` no UPDATE);
 *   2. o ALCANCE é idêntico por COMANDO, provado por COMPARAÇÃO das expressões
 *      sobre o mesmo universo de papéis e organizações — não por leitura do SQL;
 *   3. o número de chamadas ao helper da escrita, CONTADO (não cronometrado), é
 *      zero com o conserto e volta a crescer por linha com a `for all` de volta.
 *
 * ─── A SONDA, e por que ela é `webhook_sources` ───────────────────────────────
 *
 * O teste de efeito precisa de uma tabela em que o termo de escrita sobreviva ao
 * planner. `A OR (A AND B)` é absorvido para `A`: uma sonda cuja escrita fosse
 * `leitura AND papel` mediria ZERO mesmo com a `for all` de volta — zero por
 * instrumento cego, não por conserto. O oficial usava `api_tokens`, que no fork
 * não tem regra de escrita para a sessão. Em `webhook_sources` a escrita é
 * `_full OR (membro AND fn_role_at_least(organization_id,'manager'))` e a leitura
 * é `membro OR fn_is_platform_admin()`: lida de FORA da organização, membro e
 * plataforma são falsos e sobra `_full` SOZINHO, termo de topo do OR — sem par
 * para absorver, e por linha, porque é o qual da RLS.
 *
 * ─── O segredo, e o que a cerca de plataforma exige ────────────────────────
 *
 * `tenant_integrations` (tokens OAuth e segredo do webhook) guarda segredo e é
 * lida por rota de plataforma. A cerca `platform-admin-full-so-escreve` exige
 * que a policy de ESCRITA cite a `_full` e nunca a pura — ela é preservada:
 * `tenant_integrations_admin_write` continua existindo com o MESMO nome, agora
 * `for update`. A leitura segue com `fn_is_platform_admin()` no ramo de
 * plataforma, inalterada.
 *
 * Conectar como `postgres` mediria NADA (rolbypassrls = t): tudo roda como
 * `authenticated` com o JWT do usuário.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

/** Saída de dados do psql, sem as linhas de comando (`SET`, `BEGIN`, o JSON do claims…). */
function dados(script: string): string[] {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres",
      "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: script, encoding: "utf8" },
  )
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l !== "" && !/^(SET|RESET|BEGIN|COMMIT|ROLLBACK|DO|INSERT 0 \d+|UPDATE \d+|DELETE \d+)$/.test(l) && !l.startsWith('{"sub"'));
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

/**
 * [tabela, papel do WITH CHECK da escrita, nomes das três policies por comando,
 *  USING/CHECK de antes].
 */
const FATIA: ReadonlyArray<readonly [string, string, { update: string; insert: string; delete: string }]> = [
  ["tenant_integrations", "manager", {
    update: "tenant_integrations_admin_write",
    insert: "tenant_integrations_admin_insert",
    delete: "tenant_integrations_admin_delete",
  }],
  ["webhook_sources", "manager", {
    update: "webhook_sources_manager_write",
    insert: "webhook_sources_manager_insert",
    delete: "webhook_sources_manager_delete",
  }],
  ["org_guardrail_layers", "admin", {
    update: "org_guardrail_layers_admin_write",
    insert: "org_guardrail_layers_admin_insert",
    delete: "org_guardrail_layers_admin_delete",
  }],
  ["org_voice_calls", "admin", {
    update: "org_voice_calls_admin_write",
    insert: "org_voice_calls_admin_insert",
    delete: "org_voice_calls_admin_delete",
  }],
];

/**
 * O `USING` da LEITURA esperado. A 1095 não tocou a leitura; a 1313 restringiu a de
 * `webhook_sources` a gerente ou acima, o mesmo piso das rotas (a linha guarda o segredo da fonte).
 */
function leituraAntiga(tabela: string): string {
  if (tabela === "webhook_sources") {
    return "(organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, 'manager')) or public.fn_is_platform_admin()";
  }
  return "organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()";
}

/** O `USING` da escrita antes da 1095 — valia para UPDATE e DELETE do `for all`. */
function escritaUsandoAntiga(_tabela: string): string {
  return "public.fn_is_platform_admin_full() or (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, PLACEHOLDER))";
}

/** O `WITH CHECK` da escrita antes da 1095 — decidia o INSERT e o segundo gate do UPDATE. */
function escritaCheckAntiga(tabela: string, papel: string): string {
  return escritaUsandoAntiga(tabela).replace("PLACEHOLDER", `'${papel}'`);
}

const ORG_A = "ffffffff-5422-6000-8000-0000000000aa";
const ORG_B = "ffffffff-5422-6000-8000-0000000000bb";
const ADMIN_A = "ffffffff-5422-6000-8000-0000000000a1";
const MANAGER_A = "ffffffff-5422-6000-8000-0000000000a2";
const AGENT_A = "ffffffff-5422-6000-8000-0000000000a3";
const VIEWER_A = "ffffffff-5422-6000-8000-0000000000a4";
const ADMIN_B = "ffffffff-5422-6000-8000-0000000000b1";
const FULL = "ffffffff-5422-6000-8000-0000000000f1";
const READONLY = "ffffffff-5422-6000-8000-0000000000f2";
/** Funil e etapa da sonda: `webhook_sources` exige os dois. */
const FUNIL_A = "ffffffff-5422-6000-8000-0000000000d1";
const ETAPA_A = "ffffffff-5422-6000-8000-0000000000d2";

const PAPEIS = [ADMIN_A, MANAGER_A, AGENT_A, VIEWER_A, ADMIN_B, FULL, READONLY];
/** 300 linhas: a chamada é por linha, e 300 não se confunde com ruído de arredondamento. */
const LINHAS = 300;

beforeAll(() => {
  dados(`
    insert into auth.users (id, email) values
      ('${ADMIN_A}',   'admin-5422f@invariant.test'),
      ('${MANAGER_A}', 'manager-5422f@invariant.test'),
      ('${AGENT_A}',   'agent-5422f@invariant.test'),
      ('${VIEWER_A}',  'viewer-5422f@invariant.test'),
      ('${ADMIN_B}',   'admin-b-5422f@invariant.test'),
      ('${FULL}',      'full-5422f@invariant.test'),
      ('${READONLY}',  'readonly-5422f@invariant.test')
    on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'admin-5422f-a', 'Admin 5422f A', 'Admin 5422f A'),
      ('${ORG_B}', 'admin-5422f-b', 'Admin 5422f B', 'Admin 5422f B')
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
      ('${FULL}',     '${FULL}', 'full',             false, 'invariante 5422f admin do tenant'),
      ('${READONLY}', '${FULL}', 'support_readonly', false, 'invariante 5422f admin do tenant');
    delete from public.webhook_sources where organization_id in ('${ORG_A}', '${ORG_B}');
    insert into public.crm_pipelines (id, organization_id, name, slug)
      values ('${FUNIL_A}', '${ORG_A}', 'sonda 5422f', 'sonda-5422f')
    on conflict (id) do nothing;
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${ETAPA_A}', '${ORG_A}', '${FUNIL_A}', 'sonda 5422f', 'sonda-5422f', 1)
    on conflict (id) do nothing;
    insert into public.webhook_sources (organization_id, name, path_token, default_pipeline_id, default_stage_id)
      select '${ORG_A}', 'sonda 5422f ' || g, 'sonda-5422f-' || g, '${FUNIL_A}', '${ETAPA_A}'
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

/** A expressão que DECIDE o comando: INSERT só tem WITH CHECK; os outros têm USING (o UPDATE tem os dois). */
function decisao(tabela: string, cmd: string): string {
  const p = policiesVivas(tabela)[cmd];
  if (!p) throw new Error(`${tabela}: policy de ${cmd} não existe`);
  return cmd === "INSERT" ? p.check : p.usando;
}

/**
 * Compara, para o MESMO escopo de cada tabela da fatia, o que as policies VIVAS
 * decidem e o que as DUAS policies de antes decidiam — COMANDO a COMANDO, com a
 * mesma divisão que o `for all` fazia (INSERT pelo WITH CHECK, UPDATE por
 * USING+WITH CHECK, DELETE pelo USING). As expressões dependem só de
 * `organization_id`: o universo é todo escopo alcançável, avaliado nas duas
 * organizações, então a igualdade vale para toda linha, não só as semeadas. O
 * eixo "dono" das fatias anteriores não existe aqui — nenhuma das 4 policies
 * cita coluna de dono, e a igualdade é provada sobre o espaço inteiro de
 * `organization_id`.
 */
function divergenciasDeAlcance(): string[] {
  const ruins: string[] = [];
  for (const [tabela, papel] of FATIA) {
    const vivas = policiesVivas(tabela);
    const checkAntigo = escritaCheckAntiga(tabela, papel);
    const usandoAntigo = escritaUsandoAntiga(tabela).replace("PLACEHOLDER", `'${papel}'`);
    if (vivas.ALL) ruins.push(`${tabela}: ainda tem policy para ALL`);
    if (!vivas.SELECT) ruins.push(`${tabela}: sem policy de SELECT`);
    for (const cmd of ["INSERT", "UPDATE", "DELETE"]) {
      const p = vivas[cmd];
      if (!p) { ruins.push(`${tabela}: sem policy de ${cmd}`); continue; }
      const expr = `${p.usando}${p.check}`;
      if (!/role_at_least|fn_is_platform_admin_full/.test(expr)) ruins.push(`${tabela}.${cmd}: não exige papel`);
    }
    const leitura = decisao(tabela, "SELECT");
    const ins = decisao(tabela, "INSERT");
    // UPDATE decide por USING **e** WITH CHECK — as duas pontas da escrita não
    // são a mesma expressão em todas as tabelas, então somar só o USING faria o
    // teste passar por cima de uma perda de `manager`/`admin`.
    const updViva = vivas.UPDATE;
    const upd = updViva ? `(${updViva.usando}) and (${updViva.check})` : "false";
    const del = decisao(tabela, "DELETE");
    // Um processo por PAPEL (não por linha): cada `do` troca o JWT da sessão e a
    // linha devolve leitura + os três comandos, para o diff nomear quem divergiu.
    const consulta = (usuario: string) => `
      do $$ begin perform set_config('request.jwt.claims', '{"sub":"${usuario}"}', false); end $$;
      select '${usuario}|' || organization_id::text || '|' || ponto
        || '|' || (${leitura})::int
        || '|' || ((${leituraAntiga(tabela)}) or (${usandoAntigo}))::int
        || '|' || (${ins})::int || '|' || (${checkAntigo})::int
        || '|' || (${upd})::int || '|' || ((${usandoAntigo}) and (${checkAntigo}))::int
        || '|' || (${del})::int || '|' || (${usandoAntigo})::int
        from (values ('${ORG_A}'::uuid, 'propria'),
                     ('${ORG_B}'::uuid, 'alheia'))
               v(organization_id, ponto);`;
    const linhas = dados(`set role authenticated;\n${PAPEIS.map(consulta).join("\n")}`);
    for (const linha of linhas) {
      const [usuario, org, ponto, lv, la, i2, ia, u2, ua, d2, da] = linha.split("|");
      if (lv !== la) ruins.push(`${tabela} ${usuario} ${org} ${ponto}: SELECT vê ${lv}, antes via ${la}`);
      for (const [cmd, valor, antes] of [["INSERT", i2, ia], ["UPDATE", u2, ua], ["DELETE", d2, da]] as const) {
        if (valor !== antes) ruins.push(`${tabela} ${usuario} ${org} ${ponto} ${cmd}: ${valor} != ${antes}`);
      }
    }
  }
  return ruins;
}

/** Chamadas a um helper contadas pelo coletor — sem relógio no meio. */
function chamadasAposRodar(userId: string, consulta: string, funcao = "fn_role_at_least"): number {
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
      Number(noBanco(`select coalesce(sum(calls), 0) from pg_stat_user_functions where funcname = '${funcao}';`)),
    );
    if (maior > 0) break;
  }
  return maior;
}

describe("1095 (porte da 9619) — a leitura do bloco de administração do tenant não paga a regra de escrita", () => {
  it("nenhuma das 4 tem policy para ALL, e a escrita é insert/update/delete", () => {
    const ruins: string[] = [];
    for (const [tabela, , nomes] of FATIA) {
      if (policiesVivas(tabela).ALL) ruins.push(`${tabela}: ALL`);
      for (const [cmd, nome] of [["INSERT", nomes.insert], ["UPDATE", nomes.update], ["DELETE", nomes.delete]] as const) {
        const n = noBanco(
          `select count(*) from pg_policies where schemaname = 'public' and tablename = '${tabela}'
             and policyname = '${nome}' and cmd = '${cmd}';`,
        );
        if (n !== "1") ruins.push(`${tabela}: ${nome} cmd=${cmd} -> ${n}`);
      }
    }
    expect(ruins).toEqual([]);
  });

  it("o plano da contagem, lido de fora da organização, não chama o helper da escrita", () => {
    for (const [tabela] of FATIA) {
      const plano = comoUsuario(
        ADMIN_B,
        `explain (costs off, verbose) select count(*) from public.${tabela} where organization_id = '${ORG_A}';`,
      ).join("\n");
      expect(plano, `${tabela}: plano sem RLS (controle positivo)`).toMatch(/fn_user_org_ids|fn_role_at_least/);
      expect(plano, `${tabela}: a leitura ainda paga o _full da escrita`).not.toContain("fn_is_platform_admin_full");
    }
  });

  it("alcance igual: para todo papel e toda organização, cada comando decide como antes", () => {
    expect(divergenciasDeAlcance()).toEqual([]);
  }, 120_000);

  it("a CONTAGEM de chamadas ao helper da escrita é zero na leitura (300 linhas, sem cronômetro)", () => {
    // De DENTRO da organização o `OR` da leitura curto-circuita; quem paga o termo
    // de escrita é quem lê de FORA — a policy de leitura já disse não e o `for all`
    // ainda obriga a avaliar a regra de escrita, linha a linha, para 0 resultados.
    // A sonda é `webhook_sources`, onde a escrita é `_full OR (membro AND papel+)`
    // e a leitura `membro OR plataforma`: o `_full` fica sozinho, sem par
    // `A OR (A AND B)` para o planner absorver.
    expect(
      chamadasAposRodar(ADMIN_B, `select count(*) from public.webhook_sources where organization_id = '${ORG_A}';`, "fn_is_platform_admin_full"),
    ).toBe(0);
  });

  it("SABOTAGEM: devolvida a for all, o contador acusa uma chamada por linha", () => {
    // A `for all` de volta, numa transação, medida pelo MESMO instrumento do caso
    // anterior — um zero por instrumento quebrado não passaria aqui. A sonda é
    // `webhook_sources` lida de FORA da organização: a leitura é `membro OR
    // plataforma`, a escrita `_full OR (membro AND papel+)`, então não há absorção
    // possível e `_full` roda por linha.
    const ddl = `
      begin;
      drop policy if exists webhook_sources_manager_write on public.webhook_sources;
      create policy webhook_sources_manager_write on public.webhook_sources
        using (
          public.fn_is_platform_admin_full()
          or ((organization_id in (select public.fn_user_org_ids()))
              and public.fn_role_at_least(organization_id, 'manager'))
        ) with check (
          public.fn_is_platform_admin_full()
          or ((organization_id in (select public.fn_user_org_ids()))
              and public.fn_role_at_least(organization_id, 'manager'))
        );
      set track_functions = 'all';
      select pg_stat_reset_single_function_counters(p.oid)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where p.proname = 'fn_is_platform_admin_full' and n.nspname = 'public';
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${ADMIN_B}"}', false);
      select 'L:' || count(*) from public.webhook_sources where organization_id = '${ORG_A}';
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
        Number(noBanco(`select coalesce(sum(calls), 0) from pg_stat_user_functions where funcname = 'fn_is_platform_admin_full';`)),
      );
      if (coletor > 0) break;
    }
    expect(
      Math.max(naTransacao, coletor),
      `chamadas por linha com a for all de volta (xact=${naTransacao}, coletor=${coletor})`,
    ).toBeGreaterThanOrEqual(LINHAS);
  });
});
