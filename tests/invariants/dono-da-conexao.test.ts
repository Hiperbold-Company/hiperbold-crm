// Migration 1264 — a DONA do número (`channel_sessions.owner_user_id`), separada da distribuição.
// Mede no banco: só admin grava (RPC `fn_definir_dono_da_conexao`), a dona é membro ativo com papel
// de atendimento, sair da equipe ou virar leitora zera o dono, e a RPC não é alcançável pela anon.
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { Pool } from "pg";
import {
  seedGov,
  GOV_ORG as org,
  GOV_ADMIN as admin,
  GOV_MANAGER as manager,
  GOV_AGENT_A as ana,
  GOV_AGENT_B as bruno,
  GOV_VIEWER as viewer,
  GOV_SESSION as channel,
} from "./gov-helpers";

const pool = new Pool({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`, max: 5 });
const query = (text: string, args: unknown[] = []) => pool.query(text, args);
async function asUser(user: string, text: string, args: unknown[] = [], aal = "aal1") {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local role authenticated");
    await c.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: user, aal })]);
    const result = await c.query(text, args);
    await c.query("commit");
    return result;
  } catch (error) {
    await c.query("rollback");
    throw error;
  } finally {
    c.release();
  }
}
const definir = (quem: string, dona: string | null, aal = "aal1") =>
  asUser(quem, "select public.fn_definir_dono_da_conexao($1,$2,$3) r", [org, channel, dona], aal);
const donaAtual = async () =>
  (await query("select owner_user_id from channel_sessions where id=$1", [channel])).rows[0].owner_user_id as string | null;
const papel = (user: string, role: string, revogado = false) =>
  query("update user_organizations set role=$3, revoked_at=$4 where organization_id=$1 and user_id=$2", [
    org,
    user,
    role,
    revogado ? new Date() : null,
  ]);

beforeAll(() => seedGov());
beforeEach(async () => {
  await papel(ana, "agent");
  await papel(bruno, "agent");
  await query("update channel_sessions set owner_user_id=null where id=$1", [channel]);
});
afterAll(async () => {
  await papel(ana, "agent");
  await papel(bruno, "agent");
  await query("update channel_sessions set owner_user_id=null where id=$1", [channel]);
  await pool.end();
});

it("a coluna existe, é uuid, aceita nulo e aponta para auth.users com on delete set null", async () => {
  const col = await query(
    "select data_type, is_nullable from information_schema.columns where table_schema='public' and table_name='channel_sessions' and column_name='owner_user_id'",
  );
  expect(col.rows[0]).toEqual({ data_type: "uuid", is_nullable: "YES" });
  const fk = await query(
    `select confdeltype, confrelid::regclass::text alvo from pg_constraint
      where conrelid='public.channel_sessions'::regclass and contype='f'
        and conkey = array[(select attnum from pg_attribute where attrelid='public.channel_sessions'::regclass and attname='owner_user_id')]`,
  );
  expect(fk.rows[0]).toEqual({ confdeltype: "n", alvo: "auth.users" });
});

it("a atendente lê owner_user_id com a sessão dela (grant por coluna da 0998 alcança a coluna nova)", async () => {
  await definir(admin, ana);
  const r = await asUser(ana, "select owner_user_id from channel_sessions where id=$1", [channel]);
  expect(r.rows[0]?.owner_user_id).toBe(ana);
});

it("admin escolhe a dona; a RPC devolve a anterior", async () => {
  const r = await definir(admin, ana);
  expect(r.rows[0].r).toMatchObject({ owner_user_id: ana, anterior: null });
  expect(await donaAtual()).toBe(ana);
  const troca = await definir(admin, bruno);
  expect(troca.rows[0].r).toMatchObject({ owner_user_id: bruno, anterior: ana });
  await definir(admin, null);
  expect(await donaAtual()).toBeNull();
});

it.each([
  ["gerente", manager],
  ["atendente", ana],
  ["leitora", viewer],
])("%s não escolhe dona, nem a si mesma (42501)", async (_n, quem) => {
  await expect(definir(quem, quem)).rejects.toMatchObject({ code: "42501" });
  expect(await donaAtual()).toBeNull();
});

it("admin com fator cadastrado e sessão sem a verificação (aal1) é recusado; aal2 grava", async () => {
  const fator = "cccccccc-7777-4000-8000-000000000001";
  await query("insert into auth.mfa_factors(id,user_id,status,factor_type) values($1,$2,'verified','totp')", [fator, admin]);
  try {
    await expect(definir(admin, ana)).rejects.toThrow("channel_owner_mfa_required");
    expect(await donaAtual()).toBeNull();
    await definir(admin, ana, "aal2");
    expect(await donaAtual()).toBe(ana);
  } finally {
    await query("delete from auth.mfa_factors where id=$1", [fator]);
  }
});

it("leitora e pessoa de fora não podem ser dona (22023)", async () => {
  await expect(definir(admin, viewer)).rejects.toMatchObject({ code: "22023" });
  await expect(definir(admin, "cccccccc-9999-4000-8000-000000000099")).rejects.toMatchObject({ code: "22023" });
  expect(await donaAtual()).toBeNull();
});

it("a RLS de escrita não deixa a atendente se pôr de dona por UPDATE direto", async () => {
  const r = await asUser(ana, "update channel_sessions set owner_user_id=$2 where id=$1", [channel, ana]);
  expect(r.rowCount).toBe(0);
  expect(await donaAtual()).toBeNull();
});

it("o gatilho recusa dona que não é membro ativo mesmo por fora da RPC", async () => {
  await expect(query("update channel_sessions set owner_user_id=$2 where id=$1", [channel, viewer])).rejects.toMatchObject({
    code: "23514",
  });
});

it("INSERT com dona de OUTRA organização é recusado pelo gatilho (membro ativo, mas não desta org)", async () => {
  const orgB = "cccccccc-0000-4000-8000-0000000012b4";
  const deFora = "cccccccc-1111-4000-8000-0000000012b4";
  const canalNovo = "cccccccc-2222-4000-8000-0000000012b4";
  await query("insert into auth.users (id, email) values ($1, 'dona-org-b@invariant.test') on conflict do nothing", [deFora]);
  await query(
    "insert into public.organizations (id, slug, legal_name, display_name) values ($1, 'dona-org-b', 'Dona Org B', 'Dona B') on conflict do nothing",
    [orgB],
  );
  await query(
    "insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ($1, $2, 'agent', now()) on conflict do nothing",
    [deFora, orgB],
  );
  await expect(
    query(
      "insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, owner_user_id) values ($1, $2, 'dona-org-b-inv', '\\x00'::bytea, $3)",
      [canalNovo, org, deFora],
    ),
  ).rejects.toMatchObject({ code: "23514" });
  expect((await query("select 1 from channel_sessions where id=$1", [canalNovo])).rowCount).toBe(0);
});

it("revogar a dona zera o dono", async () => {
  await definir(admin, ana);
  await papel(ana, "agent", true);
  expect(await donaAtual()).toBeNull();
});

it("a dona que vira leitora deixa de ser dona", async () => {
  await definir(admin, bruno);
  await papel(bruno, "viewer");
  expect(await donaAtual()).toBeNull();
});

it("subir de papel (agent → manager) não tira a dona", async () => {
  await definir(admin, ana);
  await papel(ana, "manager");
  expect(await donaAtual()).toBe(ana);
});

it("execute da RPC é revogado de anon e de PUBLIC; authenticated alcança", async () => {
  const r = await query(
    `select has_function_privilege('anon', 'public.fn_definir_dono_da_conexao(uuid,uuid,uuid)', 'execute') anon,
            has_function_privilege('authenticated', 'public.fn_definir_dono_da_conexao(uuid,uuid,uuid)', 'execute') auth,
            exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                     where p.oid='public.fn_definir_dono_da_conexao(uuid,uuid,uuid)'::regprocedure and a.grantee=0) publico`,
  );
  expect(r.rows[0]).toEqual({ anon: false, auth: true, publico: false });
});
