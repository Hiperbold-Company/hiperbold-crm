/**
 * Instalar "Honorários" ou "Financeiro" pela tela não pode esperar o tráfego do resto do CRM.
 *
 * O mesmo defeito de Cadências (1063): as duas provisionadoras terminavam em
 * `fn_proteger_modulo_provisionado()`, que refaz as policies de suporte de TODA tabela de organização
 * (`drop policy`/`create policy` = AccessExclusiveLock em ~84 tabelas). A tela instala pela RPC
 * `fn_modulo_instalar` como `service_role` (`lock_timeout` de 4 s e `statement_timeout` de 8 s do
 * `authenticator`), e as esperas somadas num banco em uso estouravam em 57014.
 *
 * Diferença de Cadências: as tabelas destes dois módulos são GRAVÁVEIS por `authenticated`, então a
 * varredura era a fonte das travas `support_write_*` (0274) e `modulo_ativo_*` (1016) delas. A 1067
 * as recria no próprio corpo, só nas tabelas do módulo. O caso que prova que nada se perdeu é o
 * último de cada bloco: depois de instalar, rodar a varredura global não muda nada nas tabelas.
 *
 * Nenhum caso depende de relógio: a leitura aberta fica aberta até o fim, e qualquer espera por ela
 * viraria erro de `lock_timeout`; concluir já é a prova.
 */
import { randomUUID } from "node:crypto";

import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

if (!process.env.TEST_DB_PORT) throw new Error("TEST_DB_PORT ausente — execute pnpm test:db");
const pool = new Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 6,
});

const ATOR = "e3420000-0000-4000-8000-000000000001";

interface Modulo {
  readonly modulo: string;
  readonly tabelas: readonly string[];
  /** AccessExclusiveLock fora do módulo que a instalação ainda toma, medido, com o porquê. */
  readonly exclusivasForaDoModulo: readonly string[];
  /** As travas de chave estrangeira de tabela nova (ShareRowExclusive no alvo), medidas. */
  readonly outrasForaDoModulo: readonly string[];
}

const MODULOS: readonly Modulo[] = [
  {
    modulo: "honorarios",
    tabelas: ["honorarios_contratos", "honorarios_parcelas"],
    exclusivasForaDoModulo: [],
    outrasForaDoModulo: [
      "public.crm_leads:ShareRowExclusiveLock",
      "public.financial_entries:ShareRowExclusiveLock",
      "public.organizations:ShareRowExclusiveLock",
    ],
  },
  {
    modulo: "financeiro",
    tabelas: ["sales", "sale_items", "commission_rules", "commissions", "loyalty_ledger"],
    // Vazia desde a 1070. Até ela, `fn_financeiro_ligar_caixa_a_comanda()` (0619) criava a FK do
    // núcleo `financial_entries.sale_id → sales.id` com `drop constraint if exists … add constraint`
    // num ALTER só, e o DROP CONSTRAINT levava o ALTER inteiro a AccessExclusiveLock em
    // `financial_entries` na primeira instalação. Agora o `add constraint` roda sozinho (o drop só
    // existe, em comando próprio, quando o nome está ocupado por outra coisa).
    exclusivasForaDoModulo: [],
    // `financial_entries` segue aqui: o `add constraint … foreign key` toma ShareRowExclusive, que
    // conflita com escrita em curso no caixa, não com leitura.
    outrasForaDoModulo: [
      "auth.users:ShareRowExclusiveLock",
      "public.calendar_appointments:ShareRowExclusiveLock",
      "public.calendar_event_types:ShareRowExclusiveLock",
      "public.contacts:ShareRowExclusiveLock",
      "public.financial_entries:ShareRowExclusiveLock",
      "public.organizations:ShareRowExclusiveLock",
      "public.payment_methods:ShareRowExclusiveLock",
    ],
  },
];

interface Pegada {
  ms: number;
  exclusivasForaDoModulo: string[];
  outrasForaDoModulo: string[];
}

/** O mesmo caminho da rota: `service_role`, uma transação, os prazos do `authenticator`. Desfaz no
 * fim para cada caso medir uma instalação nova. */
async function instalarMedindo(m: Modulo, vezes = 1): Promise<Pegada> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local role service_role");
    await c.query("set local lock_timeout = '4s'");
    await c.query("set local statement_timeout = '8s'");
    const t0 = Date.now();
    for (let i = 0; i < vezes; i++) {
      await c.query("select public.fn_modulo_instalar($1, $2, $3)", [ATOR, randomUUID(), m.modulo]);
    }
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
      [m.tabelas],
    );
    const exclusivas = r.rows.filter((x) => x.mode === "AccessExclusiveLock").map((x) => x.rel);
    const outras = r.rows
      .filter(
        (x) =>
          !["AccessShareLock", "RowShareLock", "RowExclusiveLock", "AccessExclusiveLock"].includes(
            x.mode,
          ),
      )
      .map((x) => `${x.rel}:${x.mode}`);
    return {
      ms,
      exclusivasForaDoModulo: [...new Set(exclusivas)],
      outrasForaDoModulo: [...new Set(outras)],
    };
  } finally {
    await c.query("rollback").catch(() => undefined);
    c.release();
  }
}

/** Uma transação aberta do resto do CRM (worker, cron, tela) que só LEU tabelas do núcleo. Inclui
 * `financial_entries` desde a 1070: a FK do caixa do Financeiro não toma mais AccessExclusive nela. */
async function leituraAberta(): Promise<PoolClient> {
  const c = await pool.connect();
  await c.query("begin");
  for (const t of [
    "contacts",
    "messages",
    "conversations",
    "crm_tasks",
    "crm_leads",
    "organizations",
    "financial_entries",
  ]) {
    await c.query(`select count(*) from public.${t}`);
  }
  return c;
}

/** RLS, ACL e cada policy (nome, comando, permissiva, papéis, expressões) das tabelas do módulo. */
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
  ).rows as { relname: string; relrowsecurity: boolean; acl: string; policies: string }[];
}

/** Instala dentro de uma transação que o chamador desfaz. */
async function instalarNaTransacao(c: PoolClient, m: Modulo): Promise<void> {
  await c.query("set local role service_role");
  await c.query("select public.fn_modulo_instalar($1, $2, $3)", [ATOR, randomUUID(), m.modulo]);
  await c.query("reset role");
}

beforeAll(async () => {
  await pool.query(
    "insert into auth.users(id, email) values ($1, $2) on conflict (id) do nothing",
    [ATOR, `${ATOR}@invariant.test`],
  );
  await pool.query(
    `insert into public.platform_admins(user_id, granted_by, scope, mfa_required, reason)
     values ($1, $1, 'full', false, 'Teste da instalação de honorários e financeiro')
     on conflict (user_id) do update set revoked_at = null, scope = 'full'`,
    [ATOR],
  );
});

afterAll(async () => {
  await pool.end();
});

for (const m of MODULOS) {
  describe(`instalar ${m.modulo} não trava o núcleo`, () => {
    it("a instalação só pega AccessExclusiveLock fora do módulo onde está medido e explicado", async () => {
      const p = await instalarMedindo(m);
      expect(
        p.exclusivasForaDoModulo,
        `fn_modulo_instalar('${m.modulo}') pegou AccessExclusiveLock fora do módulo (${p.ms} ms). Cada ` +
          `tabela espera toda leitura em curso, e a tela morre no statement_timeout de 8 s.`,
      ).toEqual(m.exclusivasForaDoModulo);
    });

    it("as outras travas fora do módulo são só as das chaves estrangeiras de tabela nova", async () => {
      // ShareRowExclusive no alvo de FK é do próprio `create table … references` e só conflita com
      // ESCRITA em curso (não com leitura); some quando as tabelas já existem.
      const p = await instalarMedindo(m);
      expect(p.outrasForaDoModulo).toEqual(m.outrasForaDoModulo);
    });

    it("uma leitura aberta no núcleo não segura a instalação", async () => {
      const leitor = await leituraAberta();
      try {
        await expect(instalarMedindo(m)).resolves.toMatchObject({
          exclusivasForaDoModulo: m.exclusivasForaDoModulo,
        });
      } finally {
        await leitor.query("rollback");
        leitor.release();
      }
    });

    it("instalar de novo, com as tabelas já criadas, não trava nada fora do módulo e não muda as tabelas", async () => {
      const segunda = await instalarMedindo(m, 2);
      // Na segunda chamada a FK do caixa já existe e as tabelas também: o que sobra é o da primeira.
      expect(segunda.exclusivasForaDoModulo).toEqual(m.exclusivasForaDoModulo);

      const c = await pool.connect();
      try {
        await c.query("begin");
        await instalarNaTransacao(c, m);
        const primeira = await foto(c, m.tabelas);
        await instalarNaTransacao(c, m);
        expect(await foto(c, m.tabelas)).toEqual(primeira);
      } finally {
        await c.query("rollback").catch(() => undefined);
        c.release();
      }
    });

    it("cada tabela do módulo nasce com RLS, sem anon, e com as travas de suporte e de módulo inativo", async () => {
      const c = await pool.connect();
      try {
        await c.query("begin");
        await instalarNaTransacao(c, m);
        const r = await c.query<{
          relname: string;
          rls: boolean;
          anon: boolean;
          policies: string[];
        }>(
          `select k.relname, k.relrowsecurity as rls,
                  (has_table_privilege('anon', k.oid, 'select') or has_table_privilege('anon', k.oid, 'insert')
                   or has_table_privilege('anon', k.oid, 'update') or has_table_privilege('anon', k.oid, 'delete')) as anon,
                  array(select p.polname::text from pg_policy p
                         where p.polrelid = k.oid and not p.polpermissive order by 1) as policies
             from pg_class k join pg_namespace n on n.oid = k.relnamespace
            where n.nspname = 'public' and k.relname = any($1::text[]) order by 1`,
          [m.tabelas],
        );
        expect(r.rows.map((x) => x.relname).sort()).toEqual([...m.tabelas].sort());
        for (const t of r.rows) {
          expect(t.rls, `${t.relname} sem RLS`).toBe(true);
          expect(t.anon, `${t.relname} acessível por anon`).toBe(false);
          // As seis restritivas: as três do suporte (a tabela é gravável por authenticated) e as três
          // de módulo inativo. Se uma tabela deixar de ser gravável, a regra 0274 tira as do suporte
          // e esta lista tem de mudar junto — o caso seguinte confere a régua contra a varredura.
          expect(t.policies, `${t.relname}`).toEqual(
            expect.arrayContaining([
              "modulo_ativo_delete",
              "modulo_ativo_insert",
              "modulo_ativo_update",
              "support_write_delete",
              "support_write_insert",
              "support_write_update",
            ]),
          );
        }
      } finally {
        await c.query("rollback").catch(() => undefined);
        c.release();
      }
    });

    it("a varredura global que saiu não acrescentaria nada às tabelas do módulo", async () => {
      const c = await pool.connect();
      try {
        await c.query("begin");
        await instalarNaTransacao(c, m);
        const antes = await foto(c, m.tabelas);
        expect(antes).toHaveLength(m.tabelas.length);
        await c.query("select public.fn_proteger_modulo_provisionado()");
        expect(await foto(c, m.tabelas)).toEqual(antes);
      } finally {
        await c.query("rollback").catch(() => undefined);
        c.release();
      }
    });
  });
}
