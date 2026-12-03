/**
 * Instalar "Cadências de e-mail" pela tela não pode esperar o tráfego do resto do CRM.
 *
 * O defeito medido: a tela instala pela RPC `fn_modulo_instalar` (papel `service_role`, pelo
 * PostgREST, que conecta como `authenticator`: `lock_timeout` de 4 s e `statement_timeout` de 8 s).
 * A provisionadora terminava em `fn_proteger_modulo_provisionado()`, que refaz as policies de
 * suporte de TODA tabela de organização do banco (`drop policy`/`create policy` pegam
 * AccessExclusiveLock em cada uma). Num banco com uso, cada tabela espera as leituras em curso;
 * as esperas somadas passam de 8 s e a instalação morre com 57014. Pelo psql, num instante calmo
 * e sem prazo, a mesma função levava 0,3 s.
 *
 * As cinco tabelas do módulo trazem a proteção no próprio corpo da provisionadora (RLS, policies,
 * ACL); a varredura global não acrescentava nada a elas, só travava o núcleo.
 */
import { randomUUID } from "node:crypto";

import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

if (!process.env.TEST_DB_PORT) throw new Error("TEST_DB_PORT ausente — execute pnpm test:db");
const pool = new Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 6,
});

const ATOR = "e3410000-0000-4000-8000-000000000001";
const ORG = "e3410000-0000-4000-8000-0000000000aa";
const TABELAS_DO_MODULO = [
  "email_cadences",
  "email_cadence_enrollments",
  "email_cadence_events",
  "email_cadence_suppressions",
  "email_cadence_recipients",
];

interface Pegada {
  ms: number;
  exclusivasForaDoModulo: string[];
  outrasForaDoModulo: string[];
}

/** O mesmo caminho da rota: `service_role`, uma transação, os prazos do `authenticator`. Desfaz no
 * fim para cada caso medir uma instalação nova. */
async function instalarMedindo(modulo: string): Promise<Pegada> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local role service_role");
    await c.query("set local lock_timeout = '4s'");
    await c.query("set local statement_timeout = '8s'");
    const t0 = Date.now();
    await c.query("select public.fn_modulo_instalar($1, $2, $3)", [ATOR, randomUUID(), modulo]);
    const ms = Date.now() - t0;
    const r = await c.query<{ rel: string; mode: string }>(
      `select n.nspname || '.' || k.relname as rel, l.mode
         from pg_locks l
         join pg_class k on k.oid = l.relation
         join pg_namespace n on n.oid = k.relnamespace
        where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
          and k.relkind in ('r', 'p') and n.nspname in ('public', 'auth')
          and not (n.nspname = 'public' and k.relname = any($1::text[]))
        order by 1, 2`,
      [TABELAS_DO_MODULO],
    );
    const exclusivas = r.rows.filter((x) => x.mode === "AccessExclusiveLock").map((x) => x.rel);
    const outras = r.rows
      .filter((x) => !["AccessShareLock", "RowShareLock", "RowExclusiveLock", "AccessExclusiveLock"].includes(x.mode))
      .map((x) => `${x.rel}:${x.mode}`);
    return { ms, exclusivasForaDoModulo: [...new Set(exclusivas)], outrasForaDoModulo: [...new Set(outras)] };
  } finally {
    await c.query("rollback").catch(() => undefined);
    c.release();
  }
}

/** Uma transação aberta do resto do CRM (worker, cron, tela) que só LEU tabelas do núcleo. */
async function leituraAberta(): Promise<PoolClient> {
  const c = await pool.connect();
  await c.query("begin");
  await c.query("select count(*) from public.contacts");
  await c.query("select count(*) from public.messages");
  await c.query("select count(*) from public.conversations");
  await c.query("select count(*) from public.crm_tasks");
  return c;
}

beforeAll(async () => {
  await pool.query("insert into auth.users(id, email) values ($1, $2) on conflict (id) do nothing", [
    ATOR,
    `${ATOR}@invariant.test`,
  ]);
  await pool.query(
    `insert into public.platform_admins(user_id, granted_by, scope, mfa_required, reason)
     values ($1, $1, 'full', false, 'Teste da instalação das cadências')
     on conflict (user_id) do update set revoked_at = null, scope = 'full'`,
    [ATOR],
  );
  await pool.query(
    `insert into public.organizations (id, slug, legal_name, display_name)
     values ($1, 'cad-inst', 'Cadências Instalação LTDA', 'Cadências Instalação') on conflict (id) do nothing`,
    [ORG],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("instalar cadências de e-mail não trava o núcleo", () => {
  it("a instalação não pega AccessExclusiveLock em nenhuma tabela que não é do módulo", async () => {
    const p = await instalarMedindo("cadencias");
    expect(
      p.exclusivasForaDoModulo,
      `fn_modulo_instalar('cadencias') pegou AccessExclusiveLock em ${p.exclusivasForaDoModulo.length} ` +
        `tabela(s) de fora do módulo (${p.ms} ms). Cada uma espera toda leitura em curso, e a tela morre ` +
        `no statement_timeout de 8 s do authenticator.`,
    ).toEqual([]);
  });

  it("uma leitura aberta no núcleo não segura a instalação", async () => {
    const leitor = await leituraAberta();
    try {
      // O leitor fica aberto até o fim: qualquer espera por ele viraria 55P03 em 4 s. Concluir já é a prova.
      await expect(instalarMedindo("cadencias")).resolves.toMatchObject({ exclusivasForaDoModulo: [] });
    } finally {
      await leitor.query("rollback");
      leitor.release();
    }
  });

  it("as travas que sobram fora do módulo são só as das chaves estrangeiras de tabela nova", async () => {
    const p = await instalarMedindo("cadencias");
    // ShareRowExclusive no alvo de FK é do próprio `create table … references` e só conflita com
    // ESCRITA em curso (não com leitura); some quando as tabelas já existem.
    expect(p.outrasForaDoModulo).toEqual([
      "auth.users:ShareRowExclusiveLock",
      "public.contacts:ShareRowExclusiveLock",
      "public.crm_leads:ShareRowExclusiveLock",
      "public.organizations:ShareRowExclusiveLock",
    ]);
  });

  // Controle do instrumento, PULADO na suíte: depende de relógio (folga de ~1 s) e da ordem do
  // pg_class, e oscila em máquina carregada. Foi rodado na investigação (evidência no relatório
  // de 02/12/2026); os outros casos provam o conserto sem depender de tempo.
  it.skip("com tráfego que soma mais de 8 s de espera, a varredura global que saiu estoura em 57014 (controle do instrumento)", async () => {
    // Três transações de leitura, cada uma solta a sua tabela 3 s depois da anterior, NA ORDEM em
    // que a varredura de travas de suporte as visita: cada espera fica abaixo do lock_timeout de
    // 4 s, a soma passa do statement_timeout de 8 s. É a forma do erro relatado no homolog.
    const alvos = ["contacts", "crm_tasks", "messages"];
    const ordem = (
      await pool.query<{ relname: string }>(
        `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
            and exists (select 1 from pg_attribute a where a.attrelid = c.oid
                         and a.attname = 'organization_id' and not a.attisdropped)`,
      )
    ).rows
      .map((r) => r.relname)
      .filter((t) => alvos.includes(t));
    expect([...ordem].sort()).toEqual([...alvos].sort());

    async function trafego(): Promise<() => Promise<void>> {
      const leitores = await Promise.all(
        ordem.map(async (tabela) => {
          const c = await pool.connect();
          await c.query("begin");
          await c.query(`select count(*) from public.${tabela}`);
          return c;
        }),
      );
      const timers = leitores.map((c, i) =>
        setTimeout(() => void c.query("rollback").catch(() => undefined), 3000 * (i + 1)),
      );
      return async () => {
        timers.forEach(clearTimeout);
        for (const c of leitores) {
          await c.query("rollback").catch(() => undefined);
          c.release();
        }
      };
    }

    // Controle positivo: o instrumento produz o 57014 relatado com a varredura que saiu.
    const soltar1 = await trafego();
    let codigo: string | undefined;
    try {
      const c = await pool.connect();
      try {
        await c.query("begin");
        await c.query("set local lock_timeout = '4s'");
        await c.query("set local statement_timeout = '8s'");
        await c.query("select public.fn_proteger_modulo_provisionado()");
      } catch (erro) {
        codigo = (erro as { code?: string }).code;
      } finally {
        await c.query("rollback").catch(() => undefined);
        c.release();
      }
    } finally {
      await soltar1();
    }
    expect(codigo, "o tráfego sintético não reproduziu o statement_timeout").toBe("57014");
  }, 30000);

  it("a varredura global que saiu não acrescentava nada às cinco tabelas do módulo", async () => {
    const c = await pool.connect();
    const foto = async () =>
      (
        await c.query(
          `select k.relname, k.relrowsecurity, coalesce(k.relacl::text, '') as acl,
                  coalesce((select string_agg(p.polname || ':' || p.polcmd::text || ':' || p.polpermissive::text || ':' || p.polroles::text || ':' || coalesce(pg_get_expr(p.polqual, p.polrelid), '') || ':' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''), ',' order by p.polname)
                              from pg_policy p where p.polrelid = k.oid), '') as policies
             from pg_class k join pg_namespace n on n.oid = k.relnamespace
            where n.nspname = 'public' and k.relname = any($1::text[]) order by 1`,
          [TABELAS_DO_MODULO],
        )
      ).rows;
    try {
      await c.query("begin");
      await c.query("set local role service_role");
      await c.query("select public.fn_modulo_instalar($1, $2, 'cadencias')", [ATOR, randomUUID()]);
      await c.query("reset role");
      const antes = await foto();
      expect(antes).toHaveLength(TABELAS_DO_MODULO.length);
      await c.query("select public.fn_proteger_modulo_provisionado()");
      expect(await foto()).toEqual(antes);
    } finally {
      await c.query("rollback").catch(() => undefined);
      c.release();
    }
  });
});
