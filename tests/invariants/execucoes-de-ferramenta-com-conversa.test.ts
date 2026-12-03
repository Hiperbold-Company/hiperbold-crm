/**
 * Últimas execuções de uma ferramenta da IA com a conversa (migration 1073), medidas no banco
 * instalado pelo baseline:
 *
 * - `fn_execucoes_recentes_de_ferramenta` devolve a conversa do turno e o nome de exibição do
 *   contato, só quando a conversa é da MESMA organização do traço (o traço não tem FK: um
 *   `conversation_id` de outra organização volta nulo, sem link e sem nome);
 * - conversa apagada ou traço sem conversa: nulo;
 * - o mesmo recorte da 1050 (só a organização e a ferramenta pedidas, só turno real, mais nova
 *   primeiro, sem o texto do erro, teto de linhas);
 * - invoker e fora do alcance de anon/authenticated.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

if (!process.env.TEST_DB_CONTAINER) throw new Error("Rode via pnpm test:db");
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 4,
});

const orgA = randomUUID();
const orgB = randomUUID();
const contatoA = randomUUID();
const contatoB = randomUUID();
const conversaA = randomUUID();
const conversaB = randomUUID();
const conversaApagada = randomUUID();
const DESDE = "2026-11-01T03:00:00Z";
const X = "crm_move_lead_stage";

async function traco(org: string, criadoEm: string, conversa: string | null, ferramentas: unknown[], previa = false) {
  await pool.query(
    `insert into agent_turn_traces(organization_id, job_id, preview_run_id, conversation_id, is_dry_run, status, ferramentas, created_at)
     values ($1, $2, $3, $4, $5, 'completed', $6::jsonb, $7::timestamptz)`,
    [
      org,
      previa ? null : randomUUID(),
      previa ? `previa-${randomUUID()}` : null,
      conversa,
      previa,
      JSON.stringify(ferramentas),
      criadoEm,
    ],
  );
}

const chamada = (nome: string, estado = "ok", erro: string | null = null) => ({ nome, estado, erro, duracao_ms: 5 });

beforeAll(async () => {
  for (const [org, contato, conversa, nome] of [
    [orgA, contatoA, conversaA, "Maria 1073"],
    [orgB, contatoB, conversaB, "Vizinha 1073"],
  ] as const) {
    await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Teste','Teste')", [org]);
    const sessao = randomUUID();
    await pool.query(
      "insert into channel_sessions(id, organization_id, waha_session_name, webhook_secret_encrypted) values($1, $2, $3, '\\x00'::bytea)",
      [sessao, org, `sess-1073-${sessao}`],
    );
    await pool.query("insert into contacts(id, organization_id, name, display_name) values($1, $2, 'Nome civil', $3)", [
      contato,
      org,
      nome,
    ]);
    await pool.query(
      "insert into conversations(id, organization_id, contact_id, channel_session_id, status) values($1, $2, $3, $4, 'open')",
      [conversa, org, contato, sessao],
    );
  }

  // Org A: turno na própria conversa; turno sem conversa; turno apontando para conversa da org B
  // (dado inconsistente que o join não pode deixar vazar); turno numa conversa que não existe
  // mais; prévia na própria conversa (fora do recorte).
  await traco(orgA, "2026-11-25T12:00:00Z", conversaA, [chamada(X, "ok", "texto livre do erro")]);
  await traco(orgA, "2026-11-24T12:00:00Z", null, [chamada(X, "falhou")]);
  await traco(orgA, "2026-11-23T12:00:00Z", conversaB, [chamada(X)]);
  await traco(orgA, "2026-11-22T12:00:00Z", conversaApagada, [chamada(X, "bloqueada")]);
  await traco(orgA, "2026-11-21T12:00:00Z", conversaA, [chamada(X)], true);
  // Org B, a própria.
  await traco(orgB, "2026-11-20T12:00:00Z", conversaB, [chamada(X)]);
});
afterAll(async () => {
  await pool.end();
});

const execucoes = async (org: string, limite: number | null = 5, ferramenta = X) =>
  (
    await pool.query(
      "select * from public.fn_execucoes_recentes_de_ferramenta($1, $2, $3::timestamptz, $4)",
      [org, ferramenta, DESDE, limite],
    )
  ).rows as Array<Record<string, unknown>>;

describe("1073: fn_execucoes_recentes_de_ferramenta", () => {
  it("traz a conversa e o nome de exibição do contato da mesma organização; o resto vem nulo", async () => {
    const linhas = await execucoes(orgA);
    expect(
      linhas.map((l) => [new Date(l.executada_em as string).toISOString(), l.estado, l.conversation_id, l.contact_name]),
    ).toEqual([
      ["2026-11-25T12:00:00.000Z", "ok", conversaA, "Maria 1073"],
      ["2026-11-24T12:00:00.000Z", "falhou", null, null],
      ["2026-11-23T12:00:00.000Z", "ok", null, null],
      ["2026-11-22T12:00:00.000Z", "bloqueada", null, null],
    ]);
    expect(JSON.stringify(linhas)).not.toContain("Vizinha 1073");
    expect(JSON.stringify(linhas)).not.toContain("texto livre do erro");
    expect(Object.keys(linhas[0]!).sort()).toEqual([
      "agent_id",
      "agent_name",
      "contact_name",
      "conversation_id",
      "estado",
      "executada_em",
    ]);
  });

  it("a outra organização vê só as próprias, com a própria conversa; teto de 1 a 20", async () => {
    const deB = await execucoes(orgB);
    expect(deB.map((l) => [l.conversation_id, l.contact_name])).toEqual([[conversaB, "Vizinha 1073"]]);
    expect(await execucoes(orgA, 2)).toHaveLength(2);
    expect(await execucoes(orgA, 0)).toHaveLength(1);
    expect(await execucoes(orgA, 5, "crm_ferramenta_que_nao_existe")).toHaveLength(0);
  });

  it("contato pessoal: a execução aparece, mas sem a conversa e sem o nome", async () => {
    await pool.query("update contacts set is_personal = true where organization_id = $1", [orgA]);
    try {
      const linhas = await execucoes(orgA);
      expect(linhas[0]!.estado).toBe("ok");
      expect(linhas[0]!.conversation_id).toBeNull();
      expect(linhas[0]!.contact_name).toBeNull();
      expect(JSON.stringify(linhas)).not.toContain("Maria 1073");
    } finally {
      await pool.query("update contacts set is_personal = false where organization_id = $1", [orgA]);
    }
  });

  it("é invoker e só o service_role executa", async () => {
    const { rows } = await pool.query(`select p.prosecdef,
        has_function_privilege('anon', p.oid, 'execute') as anon,
        has_function_privilege('authenticated', p.oid, 'execute') as membro,
        has_function_privilege('service_role', p.oid, 'execute') as servidor,
        p.proconfig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'fn_execucoes_recentes_de_ferramenta'`);
    expect(rows).toEqual([
      { prosecdef: false, anon: false, membro: false, servidor: true, proconfig: ["search_path=public, pg_temp"] },
    ]);
  });
});
