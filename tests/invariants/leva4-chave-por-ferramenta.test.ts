/**
 * Chave liga/desliga e usos das ferramentas da IA (Leva 4, migration 1050) medidos no banco
 * instalado pelo baseline:
 *
 * - `ai_tools_desligadas`: RLS por organização (o membro lê só as da própria), authenticated só
 *   lê, anon nada, escrita só do service role;
 * - `fn_usos_de_ferramentas_no_mes`: conta só a organização pedida, só desde `p_desde`, só turno
 *   real (sem prévia nem teste), cada chamada uma vez;
 * - `fn_ultimas_execucoes_de_ferramenta`: mais nova primeiro, só a organização e a ferramenta
 *   pedidas, teto de linhas, nome do agente só da mesma organização, sem o texto do erro;
 * - as duas funções: invoker e fora do alcance de anon/authenticated.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

if (!process.env.TEST_DB_CONTAINER) throw new Error("Rode via pnpm test:db");
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 8,
});

const orgA = randomUUID();
const orgB = randomUUID();
const userA = randomUUID();
const userB = randomUUID();
let agenteA = "";
let agenteB = "";

const INICIO_DO_MES = "2026-11-01T03:00:00Z";
const X = "crm_move_lead_stage";
const Y = "crm_add_case_note";

const chamada = (nome: string, estado = "ok", erro: string | null = null) => ({ nome, estado, erro, duracao_ms: 10 });

async function traco(
  org: string,
  criadoEm: string,
  ferramentas: unknown[],
  opcoes: { agente?: string | null; previa?: boolean; dryRun?: boolean } = {},
) {
  const previa = opcoes.previa === true;
  await pool.query(
    `insert into agent_turn_traces(organization_id, job_id, preview_run_id, agent_id, is_dry_run, status, ferramentas, created_at)
     values ($1, $2, $3, $4, $5, 'completed', $6::jsonb, $7::timestamptz)`,
    [
      org,
      previa ? null : randomUUID(),
      previa ? `previa-${randomUUID()}` : null,
      opcoes.agente ?? null,
      opcoes.dryRun === true || previa,
      JSON.stringify(ferramentas),
      criadoEm,
    ],
  );
}

beforeAll(async () => {
  for (const [o, u] of [
    [orgA, userA],
    [orgB, userB],
  ] as const) {
    await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Teste','Teste')", [o]);
    await pool.query("insert into auth.users(id,email) values($1::uuid, $1::text || '@invariant.test')", [u]);
    await pool.query(
      "insert into user_organizations(user_id,organization_id,role,accepted_at) values($1,$2,'manager',now())",
      [u, o],
    );
  }
  agenteA = (
    await pool.query<{ id: string }>(
      "insert into ai_agents(organization_id,name,system_prompt) values($1,'Sofia 1050','Prompt') returning id",
      [orgA],
    )
  ).rows[0]!.id;
  agenteB = (
    await pool.query<{ id: string }>(
      "insert into ai_agents(organization_id,name,system_prompt) values($1,'Outra org 1050','Prompt') returning id",
      [orgB],
    )
  ).rows[0]!.id;

  await pool.query("insert into ai_tools_desligadas(organization_id,tool_name) values($1,$3),($2,$4)", [orgA, orgB, X, Y]);

  // Org A, no mês: X duas vezes no mesmo turno + Y; X em outro turno (falhou); X num turno cujo
  // agente é de OUTRA organização (o nome não pode vazar).
  await traco(orgA, "2026-11-10T12:00:00Z", [chamada(X), chamada(Y), chamada(X, "bloqueada")], { agente: agenteA });
  await traco(orgA, "2026-11-20T12:00:00Z", [chamada(X, "falhou", "texto livre do erro")], { agente: agenteA });
  await traco(orgA, "2026-11-25T12:00:00Z", [chamada(X)], { agente: agenteB });
  // Org A, fora do recorte: mês passado, prévia e teste.
  await traco(orgA, "2026-10-31T12:00:00Z", [chamada(X)], { agente: agenteA });
  await traco(orgA, "2026-11-15T12:00:00Z", [chamada(X)], { previa: true });
  await traco(orgA, "2026-11-16T12:00:00Z", [chamada(X)], { dryRun: true, agente: agenteA });
  // Org B, no mês.
  await traco(orgB, "2026-11-12T12:00:00Z", [chamada(X), chamada(X)], { agente: agenteB });
});
afterAll(async () => {
  await pool.end();
});

const contarComo = async (userId: string): Promise<string[]> => {
  const cliente = await pool.connect();
  try {
    await cliente.query("begin");
    await cliente.query("set local role authenticated");
    await cliente.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId })]);
    const { rows } = await cliente.query<{ organization_id: string }>(
      "select organization_id from public.ai_tools_desligadas where organization_id in ($1, $2)",
      [orgA, orgB],
    );
    return [...new Set(rows.map((r) => r.organization_id))];
  } finally {
    await cliente.query("rollback");
    cliente.release();
  }
};

describe("1050: ai_tools_desligadas", () => {
  it("nasce com RLS; authenticated só lê; anon nada; service_role escreve", async () => {
    const { rows } = await pool.query(`select
      (select relrowsecurity from pg_class where oid = 'public.ai_tools_desligadas'::regclass) as rls,
      has_table_privilege('anon','public.ai_tools_desligadas','select') as anon_le,
      has_table_privilege('authenticated','public.ai_tools_desligadas','select') as membro_le,
      has_table_privilege('authenticated','public.ai_tools_desligadas','insert') as membro_insere,
      has_table_privilege('authenticated','public.ai_tools_desligadas','delete') as membro_apaga,
      has_table_privilege('authenticated','public.ai_tools_desligadas','update') as membro_altera,
      has_table_privilege('service_role','public.ai_tools_desligadas','insert') as servidor_insere,
      has_table_privilege('service_role','public.ai_tools_desligadas','delete') as servidor_apaga`);
    expect(rows[0]).toEqual({
      rls: true,
      anon_le: false,
      membro_le: true,
      membro_insere: false,
      membro_apaga: false,
      membro_altera: false,
      servidor_insere: true,
      servidor_apaga: true,
    });
  });

  it("cada membro lê só as ferramentas desligadas da própria organização", async () => {
    expect(await contarComo(userA)).toEqual([orgA]);
    expect(await contarComo(userB)).toEqual([orgB]);
  });

  it("uma linha por organização + ferramenta; outra organização pode desligar a mesma", async () => {
    await expect(
      pool.query("insert into ai_tools_desligadas(organization_id,tool_name) values($1,$2)", [orgA, X]),
    ).rejects.toMatchObject({ code: "23505" });
    await pool.query("insert into ai_tools_desligadas(organization_id,tool_name) values($1,$2)", [orgB, X]);
    await pool.query("delete from ai_tools_desligadas where organization_id = $1 and tool_name = $2", [orgB, X]);
  });
});

describe("1050: fn_usos_de_ferramentas_no_mes", () => {
  const usos = async (org: string, desde = INICIO_DO_MES) => {
    const { rows } = await pool.query<{ tool_name: string; usos: string }>(
      "select tool_name, usos from public.fn_usos_de_ferramentas_no_mes($1, $2::timestamptz) order by tool_name",
      [org, desde],
    );
    return Object.fromEntries(rows.map((r) => [r.tool_name, Number(r.usos)]));
  };

  it("conta cada chamada da organização no mês, sem mês passado, prévia nem teste", async () => {
    expect(await usos(orgA)).toEqual({ [X]: 4, [Y]: 1 });
  });

  it("a outra organização só vê as próprias", async () => {
    expect(await usos(orgB)).toEqual({ [X]: 2 });
  });

  it("o recorte é `p_desde`: o mês anterior entra só quando pedido", async () => {
    expect((await usos(orgA, "2026-10-01T03:00:00Z"))[X]).toBe(5);
  });
});

describe("1050: fn_ultimas_execucoes_de_ferramenta", () => {
  const ultimas = async (org: string, ferramenta: string, limite: number | null = 5, desde = INICIO_DO_MES) =>
    (
      await pool.query(
        "select * from public.fn_ultimas_execucoes_de_ferramenta($1, $2, $3::timestamptz, $4)",
        [org, ferramenta, desde, limite],
      )
    ).rows as Array<Record<string, unknown>>;

  it("mais nova primeiro, só a ferramenta e a organização pedidas, com o estado e sem o erro", async () => {
    const linhas = await ultimas(orgA, X);
    expect(linhas.map((l) => [new Date(l.executada_em as string).toISOString(), l.estado])).toEqual([
      ["2026-11-25T12:00:00.000Z", "ok"],
      ["2026-11-20T12:00:00.000Z", "falhou"],
      ["2026-11-10T12:00:00.000Z", "bloqueada"],
      ["2026-11-10T12:00:00.000Z", "ok"],
    ]);
    expect(Object.keys(linhas[0]!).sort()).toEqual(["agent_id", "agent_name", "estado", "executada_em"]);
    expect(JSON.stringify(linhas)).not.toContain("texto livre do erro");
  });

  it("o nome do agente só vem quando ele é da mesma organização", async () => {
    const linhas = await ultimas(orgA, X);
    expect(linhas[0]).toMatchObject({ agent_id: agenteB, agent_name: null });
    expect(linhas[1]).toMatchObject({ agent_id: agenteA, agent_name: "Sofia 1050" });
  });

  it("respeita o teto (1 a 20) e a outra organização não aparece", async () => {
    expect(await ultimas(orgA, X, 2)).toHaveLength(2);
    expect(await ultimas(orgA, X, 0)).toHaveLength(1);
    expect(await ultimas(orgA, X, null)).toHaveLength(4);
    const deB = await ultimas(orgB, X);
    expect(deB).toHaveLength(2);
    expect(deB.every((l) => l.agent_id === agenteB)).toBe(true);
    expect(await ultimas(orgA, "crm_ferramenta_que_nao_existe")).toEqual([]);
  });
});

describe("1050: as funções", () => {
  it("são invoker e só o service_role executa", async () => {
    const { rows } = await pool.query(`select p.proname, p.prosecdef,
        has_function_privilege('anon', p.oid, 'execute') as anon,
        has_function_privilege('authenticated', p.oid, 'execute') as membro,
        has_function_privilege('service_role', p.oid, 'execute') as servidor
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname in ('fn_usos_de_ferramentas_no_mes', 'fn_ultimas_execucoes_de_ferramenta')
      order by p.proname`);
    expect(rows).toEqual([
      { proname: "fn_ultimas_execucoes_de_ferramenta", prosecdef: false, anon: false, membro: false, servidor: true },
      { proname: "fn_usos_de_ferramentas_no_mes", prosecdef: false, anon: false, membro: false, servidor: true },
    ]);
  });
});
