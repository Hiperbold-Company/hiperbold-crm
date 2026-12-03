/**
 * Migration 1046 (C20 do v49): "IA aplica sozinha" por etiqueta e a fila
 * `ai_tag_suggestions`, contra o banco que o self-host instala.
 *
 *   1. `fn_definir_ia_aplica_etiqueta` grava a marca no campo À PARTE
 *      `settings.tags_ia_aplica` (a lista curada não muda), com a normalização da
 *      1023; recusa nome fora do vocabulário (`nao_existe`), devolve
 *      `sem_mudanca` quando nada muda e só o servidor executa.
 *   2. O bloco do backfill (extraído da PRÓPRIA migration) grava, na MESMA
 *      instrução, o marcador no comentário da função: com o marcador é no-op; sem
 *      ele, marca tudo o que já existia no vocabulário no campo à parte e grava o
 *      marcador; a segunda passada não remarca etiqueta nova.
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

const definir = async (o: string, tag: string, ligado: boolean): Promise<string> =>
  (await pool.query("select public.fn_definir_ia_aplica_etiqueta($1,$2,$3) as s", [o, tag, ligado])).rows[0].s;

const settingsDe = async (c: Pick<pg.Pool, "query">, o: string): Promise<Record<string, unknown>> =>
  (await c.query("select coalesce(settings,'{}'::jsonb) as s from organizations where id=$1", [o])).rows[0].s;

/** O bloco do backfill + criação da função, tirado da migration — nunca uma cópia escrita aqui. */
function blocoDaMigration(): string {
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
  it("marca no campo à parte (normalizada), sem tocar a lista curada; desmarca", async () => {
    const curadas = ["vip", { tag: "Quente", cor: "#00ff00" }];
    await pool.query(`update organizations set settings=$2::jsonb where id=$1`, [
      orgA,
      JSON.stringify({ x: 1, tags: curadas }),
    ]);
    expect(await definir(orgA, "  VIP ", true)).toBe("definida");
    expect(await definir(orgA, "quente", true)).toBe("definida");
    let s = await settingsDe(pool, orgA);
    expect(s.tags_ia_aplica).toEqual(["vip", "quente"]);
    expect(s.tags).toEqual(curadas);
    expect(s.x).toBe(1);

    expect(await definir(orgA, "Quente", false)).toBe("definida");
    s = await settingsDe(pool, orgA);
    expect(s.tags_ia_aplica).toEqual(["vip"]);
    expect(s.tags).toEqual(curadas);
  });

  it("nada a mudar devolve sem_mudanca e não grava", async () => {
    const antes = await settingsDe(pool, orgA);
    expect(await definir(orgA, "vip", true)).toBe("sem_mudanca");
    expect(await definir(orgA, "quente", false)).toBe("sem_mudanca");
    expect(await definir(orgA, "nunca-vista", false)).toBe("sem_mudanca");
    expect(await settingsDe(pool, orgA)).toEqual(antes);
  });

  it("marcar nome fora do vocabulário inteiro é nao_existe; etiqueta só em uso (grafia legada) existe", async () => {
    expect(await definir(orgA, "inventada", true)).toBe("nao_existe");
    expect((await settingsDe(pool, orgA)).tags_ia_aplica).toEqual(["vip"]);
    await pool.query("update contacts set tags=array['Em-Uso '] where id=$1", [contatoA]);
    expect(await definir(orgA, "em-uso", true)).toBe("definida");
    const s = await settingsDe(pool, orgA);
    expect(s.tags_ia_aplica).toEqual(["vip", "em-uso"]);
    // Marcar NÃO cura: a lista curada segue com duas entradas.
    expect((s.tags as unknown[]).length).toBe(2);
  });

  it("argumento inválido é 22023; organização inexistente é organizacao_nao_encontrada", async () => {
    await expect(definir(orgA, "   ", true)).rejects.toMatchObject({ code: "22023" });
    expect(await definir(randomUUID(), "x", true)).toBe("organizacao_nao_encontrada");
  });

  it("só o servidor executa; a versão de 4 argumentos não existe", async () => {
    const f = "fn_definir_ia_aplica_etiqueta(uuid,text,boolean)";
    const { rows } = await pool.query(`select
      has_function_privilege('anon','${f}','execute') as anon,
      has_function_privilege('authenticated','${f}','execute') as membro,
      has_function_privilege('service_role','${f}','execute') as servidor,
      to_regprocedure('public.fn_definir_ia_aplica_etiqueta(uuid,text,boolean,integer)') is null as sem_antiga`);
    expect(rows[0]).toEqual({ anon: false, membro: false, servidor: true, sem_antiga: true });
  });
});

const SEM_MARCADOR = "comment on function public.fn_definir_ia_aplica_etiqueta(uuid,text,boolean) is null";
const comentario = async (c: Pick<pg.Pool, "query">): Promise<string | null> =>
  (
    await c.query(
      "select obj_description('public.fn_definir_ia_aplica_etiqueta(uuid,text,boolean)'::regprocedure,'pg_proc') as d",
    )
  ).rows[0].d;

describe("1046: backfill e marcador na mesma instrução", () => {
  it("com o marcador é no-op; sem ele, marca curadas, sementes e em uso no campo à parte e grava o marcador; a segunda passada não remarca", async () => {
    const cliente = await pool.connect();
    try {
      await cliente.query("begin");
      const curadas = ["Curada", { tag: "outra", cor: "#00ff00" }];
      await cliente.query(`update organizations set settings=$2::jsonb where id=$1`, [
        orgB,
        JSON.stringify({ tags: curadas, canonical_conversation_tags: ["semente"] }),
      ]);
      await cliente.query("update contacts set tags=array['em-uso','curada'] where id=$1", [contatoB]);

      // Baseline aplicado (marcador gravado na instalação): o backfill é pulado.
      expect(await comentario(cliente)).toContain("[backfill_1046_feito]");
      await cliente.query(blocoDaMigration());
      expect((await settingsDe(cliente, orgB)).tags_ia_aplica).toBeUndefined();

      // Banco que nunca concluiu o backfill (sem marcador): o bloco o faz E grava o marcador.
      await cliente.query(SEM_MARCADOR);
      await cliente.query(blocoDaMigration());
      let s = await settingsDe(cliente, orgB);
      expect(s.tags_ia_aplica).toEqual(["curada", "em-uso", "outra", "semente"]);
      // A lista curada não muda: nada virou "do vocabulário" por causa do backfill.
      expect(s.tags).toEqual(curadas);
      expect(await comentario(cliente)).toContain("[backfill_1046_feito]");

      // `create or replace` (reaplicar o baseline) preserva o marcador.
      const def = (
        await cliente.query(
          "select pg_get_functiondef('public.fn_definir_ia_aplica_etiqueta(uuid,text,boolean)'::regprocedure) as d",
        )
      ).rows[0].d as string;
      await cliente.query(def);
      expect(await comentario(cliente)).toContain("[backfill_1046_feito]");

      // Etiqueta criada depois + segunda passada do baseline: não é remarcada.
      await cliente.query("update contacts set tags=array['em-uso','curada','nova-depois'] where id=$1", [contatoB]);
      await cliente.query(blocoDaMigration());
      s = await settingsDe(cliente, orgB);
      expect(s.tags_ia_aplica).toEqual(["curada", "em-uso", "outra", "semente"]);
    } finally {
      await cliente.query("rollback");
      cliente.release();
    }
    // O rollback devolveu o marcador e o estado.
    expect(await comentario(pool)).toContain("[backfill_1046_feito]");
  });

  it("backfill que falha não grava o marcador: a passada seguinte tenta de novo", async () => {
    const cliente = await pool.connect();
    try {
      await cliente.query("begin");
      await cliente.query(SEM_MARCADOR);
      // Sabotagem: o mesmo bloco, com um erro no meio do laço.
      const sabotado = blocoDaMigration().replace(
        "      if jsonb_array_length(v_marcadas) > 0 then",
        "      perform 1/0;\n      if jsonb_array_length(v_marcadas) > 0 then",
      );
      expect(sabotado).not.toBe(blocoDaMigration());
      await cliente.query("savepoint s");
      await expect(cliente.query(sabotado)).rejects.toMatchObject({ code: "22012" });
      await cliente.query("rollback to savepoint s");
      expect(await comentario(cliente)).toBeNull();
    } finally {
      await cliente.query("rollback");
      cliente.release();
    }
  });

  it("organização sem vocabulário nenhum não ganha o campo", async () => {
    const cliente = await pool.connect();
    try {
      await cliente.query("begin");
      const vazia = randomUUID();
      await cliente.query(
        "insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Vazia','Vazia')",
        [vazia],
      );
      await cliente.query(SEM_MARCADOR);
      await cliente.query(blocoDaMigration());
      expect((await settingsDe(cliente, vazia)).tags_ia_aplica).toBeUndefined();
    } finally {
      await cliente.query("rollback");
      cliente.release();
    }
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

describe("1046: LGPD apaga a sugestão do contato anonimizado", () => {
  it("anonimizar o contato apaga as sugestões dele e deixa as de outro contato", async () => {
    const cliente = await pool.connect();
    try {
      await cliente.query("begin");
      await cliente.query("insert into ai_tag_suggestions(organization_id,contact_id,tag) values($1,$2,'lgpd-a')", [orgA, contatoA]);
      await cliente.query("insert into ai_tag_suggestions(organization_id,contact_id,tag) values($1,$2,'lgpd-b')", [orgB, contatoB]);
      await cliente.query("update contacts set is_anonymized = true, anonymized_at = now() where id = $1", [contatoA]);
      const { rows } = await cliente.query<{ tag: string }>(
        "select tag from ai_tag_suggestions where tag like 'lgpd-%' order by tag",
      );
      expect(rows.map((r) => r.tag)).toEqual(["lgpd-b"]);
    } finally {
      await cliente.query("rollback");
      cliente.release();
    }
  });
});
