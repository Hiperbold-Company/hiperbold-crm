/**
 * Migration 1079: dois módulos não dividem a mesma tabela.
 *
 * O nome é `m_<publisher>_<name>_<objeto>`, com `-` virando `_` no publisher e no name. Como `_` é
 * também o separador, `colide` + `crm-vendas` e `colide-crm` + `vendas` geram o mesmo
 * `m_colide_crm_vendas_<objeto>`, e o `create table if not exists` do segundo reaproveitava a tabela
 * do primeiro. Agora `fn_modulo_dados_compilar` recusa (`modulo_nome_de_tabela_em_uso`) quando o nome
 * já pertence a OUTRO módulo (publisher + name), registrado em `extension_artifacts`.
 *
 * Roda via `pnpm test:db tests/invariants/modulo-nome-de-tabela-sem-colisao.test.ts`.
 */
import { createHash } from "node:crypto";
import pg, { type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

if (!process.env.TEST_DB_PORT) throw new Error("TEST_DB_PORT ausente — execute pnpm test:db");
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 4,
});

const ORG = "c011e000-0000-4000-8000-000000000001";
const TABELA = "m_colide_crm_vendas_ficha";

function manifesto(publisher: string, name: string, objetos: string[], version = "1.0.0") {
  return {
    format_version: 1,
    profile: "data",
    publisher,
    name,
    version,
    license: "MIT",
    host_api: { min: 1, max: 1 },
    permissions: ["dados.proprios"],
    dependencies: [],
    display: {
      title: { "pt-BR": "M" },
      summary: { "pt-BR": "M" },
      category: "productivity",
      icon: "ListChecks",
    },
    configuration: {},
    contributions: {},
    data: {
      mode: "declarado",
      objetos: objetos.map((slug) => ({
        slug,
        rotulo: { "pt-BR": "O" },
        campos: [{ slug: "nota", tipo: "texto", obrigatorio: true }],
      })),
    },
  };
}

/** Grava o artefato e compila, no cliente dado: a instalação real faz os dois na mesma transação. */
async function compilar(c: PoolClient | pg.Pool, m: unknown) {
  const doc = JSON.stringify(m);
  const r = await c.query<{ id: string }>(
    `insert into public.extension_artifacts(sha256, byte_length, manifest, document)
     values ($1, $2, $3::jsonb, $3) returning id`,
    [createHash("sha256").update(doc).digest("hex"), Buffer.byteLength(doc), doc],
  );
  const res = await c.query<{ resultado: { tabelas: string[] } }>(
    "select public.fn_modulo_dados_compilar($1) resultado",
    [r.rows[0]!.id],
  );
  return res.rows[0]!.resultado.tabelas;
}

async function linhas(c: PoolClient | pg.Pool, tabela: string): Promise<string[]> {
  const r = await c.query<{ nota: string }>(`select nota from public.${tabela} order by nota`);
  return r.rows.map((l) => l.nota);
}

const existe = async (tabela: string) =>
  (await pool.query("select to_regclass($1) t", [`public.${tabela}`])).rows[0].t !== null;

async function limpar() {
  await pool.query(`do $$ declare t record; begin
    for t in select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'm\\_colide\\_%'
    loop execute format('drop table if exists public.%I cascade', t.relname); end loop; end $$;`);
  await pool.query(
    "delete from public.extension_artifacts where manifest->>'publisher' in ('colide', 'colide-crm')",
  );
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations(id, slug, legal_name, display_name)
     values ($1, 'modulo-nome-colide', 'Colisão', 'Colisão') on conflict(id) do nothing`,
    [ORG],
  );
});
beforeEach(limpar);
afterAll(async () => {
  await limpar();
  await pool.end();
});

describe("nome de tabela de módulo sem colisão (1079)", () => {
  it("o segundo módulo com o mesmo nome de tabela é recusado, e a tabela do primeiro fica intacta", async () => {
    expect(await compilar(pool, manifesto("colide", "crm-vendas", ["ficha"]))).toEqual([TABELA]);
    await pool.query(`insert into public.${TABELA}(organization_id, nota) values ($1, 'do primeiro')`, [ORG]);

    const c = await pool.connect();
    try {
      await c.query("begin");
      await expect(compilar(c, manifesto("colide-crm", "vendas", ["ficha"]))).rejects.toMatchObject({
        message: "modulo_nome_de_tabela_em_uso",
        detail: `a tabela ${TABELA} já pertence ao módulo colide/crm-vendas`,
      });
    } finally {
      await c.query("rollback");
      c.release();
    }

    expect(await linhas(pool, TABELA)).toEqual(["do primeiro"]);
    // O artefato recusado não ficou: a recusa desfaz a transação inteira, como na instalação.
    const r = await pool.query(
      "select count(*)::int n from public.extension_artifacts where manifest->>'publisher' = 'colide-crm'",
    );
    expect(r.rows[0].n).toBe(0);
  });

  it("o mesmo módulo recompilado numa versão nova (artefato novo) continua passando", async () => {
    await compilar(pool, manifesto("colide", "crm-vendas", ["ficha"]));
    await pool.query(`insert into public.${TABELA}(organization_id, nota) values ($1, 'v1')`, [ORG]);
    expect(await compilar(pool, manifesto("colide", "crm-vendas", ["ficha"], "1.0.1"))).toEqual([TABELA]);
    expect(await linhas(pool, TABELA)).toEqual(["v1"]);
  });

  it("módulos com nomes distintos passam, inclusive o de prefixo parecido com objeto que não colide", async () => {
    await compilar(pool, manifesto("colide", "crm-vendas", ["ficha"]));
    expect(await compilar(pool, manifesto("colide", "crm-compras", ["ficha"]))).toEqual([
      "m_colide_crm_compras_ficha",
    ]);
    // `colide-crm` + `vendas` só colide no objeto que o outro módulo declara; `outro` é livre.
    expect(await compilar(pool, manifesto("colide-crm", "vendas", ["outro"]))).toEqual([
      "m_colide_crm_vendas_outro",
    ]);
    expect(await existe("m_colide_crm_compras_ficha")).toBe(true);
    expect(await existe("m_colide_crm_vendas_outro")).toBe(true);
  });

  it("duas instalações simultâneas que colidem: a segunda espera a primeira e é recusada", async () => {
    const a = await pool.connect();
    const b = await pool.connect();
    try {
      await a.query("begin");
      await b.query("begin");
      await compilar(a, manifesto("colide", "crm-vendas", ["ficha"]));
      // B fica parado na trava por nome até A terminar; sem a trava, B não enxergaria o artefato de A.
      const segunda = compilar(b, manifesto("colide-crm", "vendas", ["ficha"])).then(
        () => "passou",
        (e: { message?: string }) => e.message,
      );
      await new Promise((r) => setTimeout(r, 300));
      await a.query("commit");
      expect(await segunda).toBe("modulo_nome_de_tabela_em_uso");
    } finally {
      await b.query("rollback").catch(() => undefined);
      await a.query("rollback").catch(() => undefined);
      a.release();
      b.release();
    }
    expect(await existe(TABELA)).toBe(true);
  });
});
