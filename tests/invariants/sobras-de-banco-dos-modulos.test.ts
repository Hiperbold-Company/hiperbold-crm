/**
 * As sobras de banco dos módulos (migration 1070), medidas pelo efeito no catálogo.
 *
 * 1. A FK do caixa do Financeiro (`financial_entries.sale_id → sales.id`) continua a mesma — nome,
 *    coluna, alvo, `on delete set null`, uma só — e o caminho de nome ocupado por outra coisa
 *    converge. A trava que ela deixou de tomar é medida em
 *    `honorarios-e-financeiro-instalam-sem-trava-no-nucleo.test.ts`.
 * 2. Compilar um módulo declarativo (`fn_modulo_dados_compilar`) não toma AccessExclusiveLock em
 *    tabela do núcleo, e a varredura global rodada depois não acrescenta nada às tabelas do módulo:
 *    nada do que ela fazia a elas se perdeu.
 * 3. REFERENCES/TRIGGER/TRUNCATE fora de `anon` e `authenticated` nas tabelas de Honorários, do
 *    Financeiro, de Cadências, do módulo declarativo e em `catalog_products`; reprovisionar cura a
 *    tabela que já existia com o grant.
 *
 * Todo caso roda numa transação desfeita no fim: o banco do gate não fica com módulo instalado.
 */
import { createHash, randomUUID } from "node:crypto";

import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

if (!process.env.TEST_DB_PORT) throw new Error("TEST_DB_PORT ausente — execute pnpm test:db");
const pool = new Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 4,
});

const ATOR = "e3430000-0000-4000-8000-000000000001";

async function naTransacao<T>(f: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    return await f(c);
  } finally {
    await c.query("rollback").catch(() => undefined);
    c.release();
  }
}

async function instalar(c: PoolClient, modulo: string): Promise<void> {
  await c.query("set local role service_role");
  await c.query("select public.fn_modulo_instalar($1, $2, $3)", [ATOR, randomUUID(), modulo]);
  await c.query("reset role");
}

async function fksDoCaixa(c: PoolClient) {
  return (
    await c.query<{ conname: string; contype: string; confdeltype: string; def: string }>(
      `select c.conname, c.contype, c.confdeltype::text, pg_get_constraintdef(c.oid) as def
         from pg_constraint c
        where c.conrelid = 'public.financial_entries'::regclass
          and (c.conname = 'financeiro_sale_id_fkey'
               or (c.contype = 'f' and c.confrelid = to_regclass('public.sales')))
        order by 1`,
    )
  ).rows;
}

const FK_ESPERADA = {
  conname: "financeiro_sale_id_fkey",
  contype: "f",
  confdeltype: "n",
  def: "FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE SET NULL",
};

/** RLS, ACL e cada policy das tabelas dadas — a mesma régua do teste da 1067. */
async function foto(c: PoolClient, tabelas: readonly string[]) {
  return (
    await c.query(
      `select k.relname, k.relrowsecurity, coalesce(k.relacl::text, '') as acl,
              coalesce((select string_agg(p.polname || ':' || p.polcmd::text || ':' || p.polpermissive::text || ':' || p.polroles::text || ':' || coalesce(pg_get_expr(p.polqual, p.polrelid), '') || ':' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''), ',' order by p.polname)
                          from pg_policy p where p.polrelid = k.oid), '') as policies
         from pg_class k join pg_namespace n on n.oid = k.relnamespace
        where n.nspname = 'public' and k.relname = any($1::text[]) order by 1`,
      [tabelas],
    )
  ).rows;
}

/** Tabelas (das dadas) em que anon ou authenticated têm TRUNCATE, REFERENCES ou TRIGGER. */
async function comPrivilegioSobrando(c: PoolClient, tabelas: readonly string[]) {
  return (
    await c.query<{ sobra: string }>(
      `select k.relname || ':' || r.papel || ':' || p.priv as sobra
         from pg_class k
         join pg_namespace n on n.oid = k.relnamespace
         cross join (values ('anon'), ('authenticated')) as r(papel)
         cross join (values ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) as p(priv)
        where n.nspname = 'public' and k.relname = any($1::text[])
          and has_table_privilege(r.papel, k.oid, p.priv)
        order by 1`,
      [tabelas],
    )
  ).rows.map((x) => x.sobra);
}

const HONORARIOS = ["honorarios_contratos", "honorarios_parcelas"];
const FINANCEIRO = ["sales", "sale_items", "commission_rules", "commissions", "loyalty_ledger"];
const CADENCIAS = [
  "email_cadences",
  "email_cadence_enrollments",
  "email_cadence_events",
  "email_cadence_suppressions",
  "email_cadence_recipients",
];

beforeAll(async () => {
  await pool.query(
    "insert into auth.users(id, email) values ($1, $2) on conflict (id) do nothing",
    [ATOR, `${ATOR}@invariant.test`],
  );
  await pool.query(
    `insert into public.platform_admins(user_id, granted_by, scope, mfa_required, reason)
     values ($1, $1, 'full', false, 'Teste das sobras de banco dos módulos')
     on conflict (user_id) do update set revoked_at = null, scope = 'full'`,
    [ATOR],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("1. a FK do caixa do Financeiro", () => {
  it("instalar cria uma FK só, com nome, coluna, alvo e ação de sempre; chamar de novo não muda nada", async () => {
    await naTransacao(async (c) => {
      await instalar(c, "financeiro");
      expect(await fksDoCaixa(c)).toEqual([FK_ESPERADA]);
      await c.query("select public.fn_financeiro_ligar_caixa_a_comanda()");
      await c.query("select public.fn_financeiro_ligar_caixa_a_comanda()");
      expect(await fksDoCaixa(c)).toEqual([FK_ESPERADA]);
    });
  });

  it("FK da relação com outro nome é respeitada: não nasce uma segunda", async () => {
    await naTransacao(async (c) => {
      await instalar(c, "financeiro");
      await c.query("alter table public.financial_entries drop constraint financeiro_sale_id_fkey");
      await c.query(
        `alter table public.financial_entries add constraint financial_entries_sale_id_fkey
           foreign key (sale_id) references public.sales(id) on delete set null`,
      );
      await c.query("select public.fn_financeiro_ligar_caixa_a_comanda()");
      expect((await fksDoCaixa(c)).map((x) => x.conname)).toEqual([
        "financial_entries_sale_id_fkey",
      ]);
    });
  });

  it("nome ocupado por outra coisa: sai e a FK certa nasce no lugar", async () => {
    await naTransacao(async (c) => {
      await instalar(c, "financeiro");
      await c.query("alter table public.financial_entries drop constraint financeiro_sale_id_fkey");
      await c.query(
        "alter table public.financial_entries add constraint financeiro_sale_id_fkey check (true)",
      );
      await c.query("select public.fn_financeiro_ligar_caixa_a_comanda()");
      expect(await fksDoCaixa(c)).toEqual([FK_ESPERADA]);
    });
  });
});

describe("2. compilar um módulo declarativo protege só as próprias tabelas", () => {
  const publisher = "sobras";
  const name = "fichario";
  const tabela = `m_${publisher}_${name}_ficha`;
  const manifesto = {
    format_version: 1,
    profile: "data",
    publisher,
    name,
    version: "1.0.0",
    license: "MIT",
    host_api: { min: 1, max: 1 },
    permissions: ["dados.proprios"],
    dependencies: [],
    display: {
      title: { "pt-BR": "Fichário" },
      summary: { "pt-BR": "Ficha" },
      category: "productivity",
      icon: "ListChecks",
    },
    configuration: {},
    contributions: {},
    data: {
      mode: "declarado",
      objetos: [
        {
          slug: "ficha",
          rotulo: { "pt-BR": "Ficha" },
          campos: [{ slug: "nota", tipo: "texto", obrigatorio: true }],
          refs: [{ slug: "pessoa", entidade: "contato", obrigatorio: true, ao_apagar: "cascata" }],
        },
      ],
    },
  };

  async function compilar(c: PoolClient): Promise<void> {
    const doc = JSON.stringify(manifesto);
    const r = await c.query<{ id: string }>(
      `insert into public.extension_artifacts(sha256, byte_length, manifest, document)
       values ($1, $2, $3::jsonb, $3)
       on conflict (sha256) do update set byte_length = excluded.byte_length
       returning id`,
      [createHash("sha256").update(doc).digest("hex"), Buffer.byteLength(doc), doc],
    );
    const res = await c.query<{ resultado: { tabelas: string[] } }>(
      "select public.fn_modulo_dados_compilar($1) resultado",
      [r.rows[0]!.id],
    );
    expect(res.rows[0]!.resultado.tabelas).toEqual([tabela]);
  }

  it("não toma AccessExclusiveLock em tabela nenhuma fora das que compilou", async () => {
    await naTransacao(async (c) => {
      await c.query("set local lock_timeout = '4s'");
      await compilar(c);
      const r = await c.query<{ rel: string }>(
        `select distinct n.nspname || '.' || k.relname as rel
           from pg_locks l
           join pg_class k on k.oid = l.relation
           join pg_namespace n on n.oid = k.relnamespace
          where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
            and l.mode = 'AccessExclusiveLock'
            and k.relkind in ('r', 'p') and n.nspname in ('public', 'auth')
            and not (n.nspname = 'public' and k.relname = $1)
          order by 1`,
        [tabela],
      );
      expect(r.rows.map((x) => x.rel)).toEqual([]);
    });
  });

  it("a tabela nasce com RLS, isolamento por organização, sem anon nem authenticated e sem travas de suporte", async () => {
    await naTransacao(async (c) => {
      await compilar(c);
      const r = await c.query<{ rls: boolean; policies: string[]; acesso: boolean }>(
        `select k.relrowsecurity as rls,
                array(select p.polname::text from pg_policy p where p.polrelid = k.oid order by 1) as policies,
                (has_table_privilege('anon', k.oid, 'select, insert, update, delete, truncate, references, trigger')
                 or has_table_privilege('authenticated', k.oid, 'select, insert, update, delete, truncate, references, trigger')) as acesso
           from pg_class k where k.oid = ('public.' || $1)::regclass`,
        [tabela],
      );
      expect(r.rows[0]).toEqual({
        rls: true,
        policies: [`tenant_isolation_${tabela}_all`],
        acesso: false,
      });
    });
  });

  it("a varredura global rodada depois não muda nada na tabela do módulo; recompilar também não", async () => {
    await naTransacao(async (c) => {
      await compilar(c);
      const antes = await foto(c, [tabela]);
      expect(antes).toHaveLength(1);
      await c.query("select public.fn_proteger_modulo_provisionado()");
      expect(await foto(c, [tabela])).toEqual(antes);
      await compilar(c);
      expect(await foto(c, [tabela])).toEqual(antes);
    });
  });
});

describe("3. TRUNCATE, REFERENCES e TRIGGER fora de anon e authenticated", () => {
  it("as tabelas de Honorários, Financeiro e Cadências nascem sem eles; catalog_products também está sem", async () => {
    await naTransacao(async (c) => {
      for (const m of ["honorarios", "financeiro", "cadencias", "catalogo_por_feed", "catalogo_do_whatsapp"]) await instalar(c, m);
      const todas = [...HONORARIOS, ...FINANCEIRO, ...CADENCIAS, "catalog_feed_sources", "catalog_whatsapp_sources", "catalog_products"];
      const existentes = (
        await c.query<{ relname: string }>(
          `select relname from pg_class where relnamespace = 'public'::regnamespace and relname = any($1::text[])`,
          [todas],
        )
      ).rows.map((x) => x.relname);
      // Controle: sem as tabelas instaladas, a ausência de privilégio seria vazia por construção.
      expect(existentes.sort()).toEqual([...todas].sort());
      expect(await comPrivilegioSobrando(c, todas)).toEqual([]);
    });
  });

  it("reprovisionar cura a tabela que já existia com REFERENCES e TRIGGER (o default ACL do Supabase)", async () => {
    await naTransacao(async (c) => {
      await instalar(c, "honorarios");
      await instalar(c, "financeiro");
      const modulos = [...HONORARIOS, ...FINANCEIRO];
      for (const t of modulos) {
        await c.query(`grant references, trigger on public.${t} to authenticated, anon`);
      }
      // Controle: o grant morde.
      expect((await comPrivilegioSobrando(c, modulos)).length).toBe(modulos.length * 4);
      await c.query("select public.fn_honorarios_provisionar()");
      await c.query("select public.fn_financeiro_provisionar()");
      expect(await comPrivilegioSobrando(c, modulos)).toEqual([]);
    });
  });
});
