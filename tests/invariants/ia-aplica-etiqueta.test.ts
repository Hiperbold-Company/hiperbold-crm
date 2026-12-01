/**
 * Migration 1046 (C20 do v49): "IA aplica sozinha" por etiqueta e a fila
 * `ai_tag_suggestions`, contra o banco que o self-host instala.
 *
 *   1. `fn_definir_ia_aplica_etiqueta` marca/desmarca com a linha travada,
 *      converte entrada em texto, preserva cor, cura etiqueta em uso ao marcar,
 *      respeita o teto e só o servidor executa.
 *   2. O backfill (extraído da PRÓPRIA migration) marca tudo o que já existia no
 *      vocabulário da tela — curadas, sementes, em uso e regras `add_tag` — e só
 *      roda enquanto a função não existe (reaplicar o baseline não remarca nada).
 *   3. `ai_tag_suggestions`: RLS isola as organizações, anon não alcança, um alvo
 *      por linha e uma pendente por alvo + etiqueta.
 *
 * Roda via `pnpm test:db tests/invariants/ia-aplica-etiqueta.test.ts`.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
const contatoA = randomUUID();
const contatoB = randomUUID();

const definir = async (o: string, tag: string, ligado: boolean, teto = 200): Promise<string> =>
  (await pool.query("select public.fn_definir_ia_aplica_etiqueta($1,$2,$3,$4) as s", [o, tag, ligado, teto])).rows[0].s;

const tags = async (o: string): Promise<unknown[]> =>
  (await pool.query("select coalesce(settings->'tags','[]'::jsonb) as t from organizations where id=$1", [o])).rows[0].t;

/** O bloco do backfill, tirado da migration — nunca uma cópia escrita aqui. */
function blocoDoBackfill(): string {
  const m = readFileSync(
    join(process.cwd(), "supabase/migrations/20261201121800_1046_ia_aplica_etiqueta.sql"),
    "utf8",
  );
  const i = m.indexOf("do $hb_1046_backfill$");
  const fim = "$hb_1046_backfill$;";
  const j = m.indexOf(fim, i + 25);
  if (i < 0 || j < 0) throw new Error("bloco do backfill não encontrado na migration");
  return m.slice(i, j + fim.length);
}

beforeAll(async () => {
  for (const [o, u, c] of [
    [orgA, userA, contatoA],
    [orgB, userB, contatoB],
  ] as const) {
    await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Teste','Teste')", [o]);
    await pool.query("insert into auth.users(id,email) values($1::uuid, $1::text || '@invariant.test')", [u]);
    await pool.query(
      "insert into user_organizations(user_id,organization_id,role,accepted_at) values($1,$2,'agent',now())",
      [u, o],
    );
    await pool.query("insert into contacts(id,organization_id,display_name) values($1,$2,'Contato Invariante')", [c, o]);
  }
});
afterAll(async () => {
  await pool.end();
});

describe("1046: fn_definir_ia_aplica_etiqueta", () => {
  it("marca entrada em texto (vira objeto) e em objeto (preserva a cor), e desmarca", async () => {
    await pool.query(
      `update organizations set settings='{"x":1,"tags":["vip",{"tag":"quente","cor":"#00ff00"}]}'::jsonb where id=$1`,
      [orgA],
    );
    expect(await definir(orgA, "VIP", true)).toBe("definida");
    expect(await definir(orgA, "quente", true)).toBe("definida");
    expect(await tags(orgA)).toEqual([
      { tag: "vip", ia_aplica: true },
      { tag: "quente", cor: "#00ff00", ia_aplica: true },
    ]);
    expect(await definir(orgA, "quente", false)).toBe("definida");
    expect(await tags(orgA)).toEqual([
      { tag: "vip", ia_aplica: true },
      { tag: "quente", cor: "#00ff00", ia_aplica: false },
    ]);
    const { rows } = await pool.query("select settings->'x' as x from organizations where id=$1", [orgA]);
    expect(rows[0].x).toBe(1);
  });

  it("marcar etiqueta fora da lista curada a acrescenta; desmarcar o que não está lá não grava nada", async () => {
    expect(await definir(orgA, "em-uso", true)).toBe("definida");
    expect((await tags(orgA)).at(-1)).toEqual({ tag: "em-uso", ia_aplica: true });
    const antes = await tags(orgA);
    expect(await definir(orgA, "nunca-vista", false)).toBe("definida");
    expect(await tags(orgA)).toEqual(antes);
  });

  it("no teto devolve limite; argumento inválido é 22023", async () => {
    expect(await definir(orgA, "mais-uma", true, 1)).toBe("limite");
    await expect(definir(orgA, "   ", true)).rejects.toMatchObject({ code: "22023" });
    expect(await definir(randomUUID(), "x", true)).toBe("organizacao_nao_encontrada");
  });

  it("só o servidor executa", async () => {
    const f = "fn_definir_ia_aplica_etiqueta(uuid,text,boolean,integer)";
    const { rows } = await pool.query(`select
      has_function_privilege('anon','${f}','execute') as anon,
      has_function_privilege('authenticated','${f}','execute') as membro,
      has_function_privilege('service_role','${f}','execute') as servidor`);
    expect(rows[0]).toEqual({ anon: false, membro: false, servidor: true });
  });
});

describe("1046: backfill único", () => {
  it("marca curadas, sementes, em uso e regras; não toca quem já tinha a chave; não roda com a função existindo", async () => {
    const cliente = await pool.connect();
    try {
      await cliente.query("begin");
      await cliente.query(
        `update organizations set settings=$2::jsonb where id=$1`,
        [orgB, JSON.stringify({ tags: ["curada", { tag: "desligada", ia_aplica: false }], canonical_conversation_tags: ["semente"] })],
      );
      await cliente.query("update contacts set tags=array['em-uso','curada'] where id=$1", [contatoB]);

      // Com a função de pé (estado depois da 1046), o bloco é no-op.
      await cliente.query(blocoDoBackfill());
      const intacto = (await cliente.query("select settings->'tags' as t from organizations where id=$1", [orgB])).rows[0].t;
      expect(intacto).toEqual(["curada", { tag: "desligada", ia_aplica: false }]);

      // Banco antigo (sem a função): o bloco roda.
      await cliente.query("drop function public.fn_definir_ia_aplica_etiqueta(uuid,text,boolean,integer)");
      await cliente.query(blocoDoBackfill());
      const depois = (await cliente.query("select settings->'tags' as t from organizations where id=$1", [orgB])).rows[0].t;
      expect(depois).toEqual([
        { tag: "curada", ia_aplica: true },
        { tag: "desligada", ia_aplica: false },
        { tag: "em-uso", ia_aplica: true },
        { tag: "semente", ia_aplica: true },
      ]);
    } finally {
      await cliente.query("rollback");
      cliente.release();
    }
    // O rollback devolveu a função.
    const { rows } = await pool.query("select count(*)::int as n from pg_proc where proname='fn_definir_ia_aplica_etiqueta'");
    expect(rows[0].n).toBe(1);
  });
});

describe("1046: ai_tag_suggestions", () => {
  beforeAll(async () => {
    await pool.query("insert into ai_tag_suggestions(organization_id,contact_id,tag) values($1,$2,'vip')", [orgA, contatoA]);
    await pool.query("insert into ai_tag_suggestions(organization_id,contact_id,tag) values($1,$2,'vip')", [orgB, contatoB]);
  });

  const contarComo = async (userId: string): Promise<number> => {
    const cliente = await pool.connect();
    try {
      await cliente.query("begin");
      await cliente.query("set local role authenticated");
      await cliente.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId })]);
      const { rows } = await cliente.query("select organization_id from ai_tag_suggestions");
      return rows.length;
    } finally {
      await cliente.query("rollback");
      cliente.release();
    }
  };

  it("cada membro vê só as sugestões da própria organização", async () => {
    const cliente = await pool.connect();
    try {
      await cliente.query("begin");
      await cliente.query("set local role authenticated");
      await cliente.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userA })]);
      const { rows } = await cliente.query("select distinct organization_id from ai_tag_suggestions");
      expect(rows.map((r) => r.organization_id)).toEqual([orgA]);
    } finally {
      await cliente.query("rollback");
      cliente.release();
    }
    expect(await contarComo(userB)).toBe(1);
  });

  it("membro não escreve (só o servidor) e anon não tem privilégio nenhum", async () => {
    const { rows } = await pool.query(`select
      has_table_privilege('anon','public.ai_tag_suggestions','select') as anon_le,
      has_table_privilege('authenticated','public.ai_tag_suggestions','select') as membro_le,
      has_table_privilege('authenticated','public.ai_tag_suggestions','insert') as membro_insere,
      has_table_privilege('authenticated','public.ai_tag_suggestions','update') as membro_altera,
      has_table_privilege('service_role','public.ai_tag_suggestions','update') as servidor_altera`);
    expect(rows[0]).toEqual({
      anon_le: false,
      membro_le: true,
      membro_insere: false,
      membro_altera: false,
      servidor_altera: true,
    });
  });

  it("uma pendente por alvo + etiqueta (caixa e espaço não enganam); decidida libera outra", async () => {
    await expect(
      pool.query("insert into ai_tag_suggestions(organization_id,contact_id,tag) values($1,$2,' VIP ')", [orgA, contatoA]),
    ).rejects.toMatchObject({ code: "23505" });
    await pool.query(
      "update ai_tag_suggestions set status='dismissed', decided_at=now() where organization_id=$1 and contact_id=$2",
      [orgA, contatoA],
    );
    await pool.query("insert into ai_tag_suggestions(organization_id,contact_id,tag) values($1,$2,'vip')", [orgA, contatoA]);
  });

  it("um alvo só por linha, e decisão coerente com o status", async () => {
    await expect(
      pool.query("insert into ai_tag_suggestions(organization_id,tag) values($1,'x')", [orgA]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      pool.query("insert into ai_tag_suggestions(organization_id,contact_id,tag,status) values($1,$2,'y','accepted')", [
        orgA,
        contatoA,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
  });
});
