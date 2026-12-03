import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * APAGAR NO FINANCEIRO EXIGE O MESMO PAPEL QUE ESCREVER (migration 1085, porte da 9617 do oficial).
 *
 * O DELETE só avalia o `USING` da policy — nunca o `WITH CHECK` —, então a régua de papel tem de
 * estar no `USING` para valer ao apagar. No fork, a régua de cada tabela é:
 *
 *  - `recurring_entries`: manager (o `for all` da 0533 deixava qualquer membro apagar — o furo que a
 *    1085 fecha);
 *  - `financial_entries`: agent, e só lançamento MANUAL ainda NÃO PAGO (0923, mais estreita que a
 *    9617 do oficial, que apagaria lançamento pago);
 *  - `financial_accounts`, `payment_methods`, `account_plans`: NINGUÉM apaga pelo PostgREST (0923
 *    não criou policy de DELETE; essas linhas se inativam). A 9617 abriria o DELETE para manager.
 *
 * A prova é pelo COMPORTAMENTO, não pelo texto da policy: para cada caso e cada papel, uma linha
 * nova é semeada como `postgres` e o usuário tenta apagá-la como `authenticated` com o próprio JWT.
 * Conectar como `postgres` mediria nada (rolbypassrls = t).
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

function psql(script: string, extra: string[] = []): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", ...extra, "-f", "-"],
    { input: script, encoding: "utf8" },
  );
}

function dados(script: string): string[] {
  return psql(script, ["-tA"])
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.startsWith("R:"));
}

const ORG_A = "fdfdfdfd-de1e-4000-8000-0000000010aa";
const ORG_B = "fdfdfdfd-de1e-4000-8000-0000000010bb";
const CONTA_A = "fdfdfdfd-de1e-4000-8000-0000000010ca";

const PAPEIS = {
  viewer: "fdfdfdfd-de1e-4000-8000-0000000010a4",
  agent: "fdfdfdfd-de1e-4000-8000-0000000010a3",
  manager: "fdfdfdfd-de1e-4000-8000-0000000010a2",
  admin: "fdfdfdfd-de1e-4000-8000-0000000010a1",
  admin_de_outra_org: "fdfdfdfd-de1e-4000-8000-0000000010b1",
  plataforma_full: "fdfdfdfd-de1e-4000-8000-0000000010f1",
  plataforma_readonly: "fdfdfdfd-de1e-4000-8000-0000000010f2",
} as const;
type Papel = keyof typeof PAPEIS;

interface Caso {
  tabela: string;
  /** Como `postgres`: o INSERT de uma linha nova em ORG_A, devolvendo o id. */
  semente: string;
  /** Quem pode apagar a linha semeada. */
  apagam: ReadonlySet<Papel>;
}

const NINGUEM: ReadonlySet<Papel> = new Set();

const CASOS: Record<string, Caso> = {
  recurring_entries: {
    tabela: "recurring_entries",
    semente: `insert into public.recurring_entries (organization_id, name, account_id, direction, amount_cents, day_of_month)
      values ('${ORG_A}', 'apagar', '${CONTA_A}', 'out', 100, 5) returning id`,
    apagam: new Set<Papel>(["manager", "admin", "plataforma_full"]),
  },
  lancamento_manual_pendente: {
    tabela: "financial_entries",
    semente: `insert into public.financial_entries (organization_id, account_id, direction, amount_cents)
      values ('${ORG_A}', '${CONTA_A}', 'in', 100) returning id`,
    // A 1085 não mexe nesta policy. Admin de plataforma em `support_readonly` não apaga (medido).
    apagam: new Set<Papel>(["agent", "manager", "admin", "plataforma_full"]),
  },
  lancamento_pago: {
    tabela: "financial_entries",
    semente: `insert into public.financial_entries (organization_id, account_id, direction, amount_cents, status, paid_at)
      values ('${ORG_A}', '${CONTA_A}', 'in', 100, 'paid', now()) returning id`,
    apagam: new Set<Papel>(["plataforma_full"]),
  },
  lancamento_recorrente: {
    tabela: "financial_entries",
    semente: `insert into public.financial_entries (organization_id, account_id, direction, amount_cents, origin)
      values ('${ORG_A}', '${CONTA_A}', 'in', 100, 'recurring') returning id`,
    apagam: new Set<Papel>(["plataforma_full"]),
  },
  financial_accounts: {
    tabela: "financial_accounts",
    semente: `insert into public.financial_accounts (organization_id, name, is_active)
      values ('${ORG_A}', 'apagar ' || gen_random_uuid(), false) returning id`,
    apagam: NINGUEM,
  },
  payment_methods: {
    tabela: "payment_methods",
    semente: `insert into public.payment_methods (organization_id, name, is_active)
      values ('${ORG_A}', 'apagar ' || gen_random_uuid(), false) returning id`,
    apagam: NINGUEM,
  },
  account_plans: {
    tabela: "account_plans",
    semente: `insert into public.account_plans (organization_id, name, direction, is_active)
      values ('${ORG_A}', 'apagar ' || gen_random_uuid(), 'in', false) returning id`,
    apagam: NINGUEM,
  },
};

beforeAll(() => {
  psql(`
    insert into auth.users (id, email)
      select id::uuid, 'fin-delete-1085-' || papel || '@invariant.test'
        from (values ${Object.entries(PAPEIS).map(([p, id]) => `('${p}', '${id}')`).join(", ")}) v(papel, id)
    on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'fin-delete-1085-a', 'Fin Delete A', 'Fin Delete A'),
      ('${ORG_B}', 'fin-delete-1085-b', 'Fin Delete B', 'Fin Delete B')
    on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${PAPEIS.admin}',   '${ORG_A}', 'admin',   now()),
      ('${PAPEIS.manager}', '${ORG_A}', 'manager', now()),
      ('${PAPEIS.agent}',   '${ORG_A}', 'agent',   now()),
      ('${PAPEIS.viewer}',  '${ORG_A}', 'viewer',  now()),
      ('${PAPEIS.admin_de_outra_org}', '${ORG_B}', 'admin', now())
    on conflict do nothing;
    delete from public.platform_admins where user_id in ('${PAPEIS.plataforma_full}', '${PAPEIS.plataforma_readonly}');
    insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason) values
      ('${PAPEIS.plataforma_full}', '${PAPEIS.plataforma_full}', 'full', false, 'invariante 1085'),
      ('${PAPEIS.plataforma_readonly}', '${PAPEIS.plataforma_full}', 'support_readonly', false, 'invariante 1085');
    insert into public.financial_accounts (id, organization_id, name)
      values ('${CONTA_A}', '${ORG_A}', 'conta das sondas 1085') on conflict (id) do nothing;
  `);
});

/** Semeia uma linha, tenta apagá-la como o papel, e diz se ela sumiu. */
function apagou(caso: Caso, papel: Papel): boolean {
  const [linha] = dados(`
    with s as (${caso.semente}) select set_config('sonda.id', id::text, false) from s;
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${PAPEIS[papel]}","role":"authenticated"}', false);
    delete from public.${caso.tabela} where id = current_setting('sonda.id')::uuid;
    reset role;
    select 'R:' || (not exists (select 1 from public.${caso.tabela} where id = current_setting('sonda.id')::uuid))::text;
  `);
  return linha === "R:true";
}

describe("financeiro — apagar exige o mesmo papel que escrever (1085)", () => {
  it("controle: o dono da tabela (postgres) apaga — a sonda não está cega", () => {
    for (const caso of Object.values(CASOS)) {
      const [linha] = dados(`
        with s as (${caso.semente}) select set_config('sonda.id', id::text, false) from s;
        delete from public.${caso.tabela} where id = current_setting('sonda.id')::uuid;
        select 'R:' || (not exists (select 1 from public.${caso.tabela} where id = current_setting('sonda.id')::uuid))::text;
      `);
      expect(linha, caso.tabela).toBe("R:true");
    }
  });

  it("por caso × papel, só apaga quem a régua da tabela permite", () => {
    const divergencias: string[] = [];
    for (const [nome, caso] of Object.entries(CASOS)) {
      for (const papel of Object.keys(PAPEIS) as Papel[]) {
        const esperado = caso.apagam.has(papel);
        const real = apagou(caso, papel);
        if (real !== esperado) divergencias.push(`${nome} × ${papel}: apagou=${real}, esperado=${esperado}`);
      }
    }
    expect(divergencias).toEqual([]);
  }, 180_000);

  it("recurring_entries: o `for all` da 0533 não existe mais — DELETE, INSERT e UPDATE por operação", () => {
    const [linha] = dados(`
      select 'R:' || string_agg(policyname || '=' || cmd, ',' order by policyname)
        from pg_policies
       where schemaname = 'public' and tablename = 'recurring_entries' and permissive = 'PERMISSIVE';
    `);
    expect(linha).toBe(
      "R:tenant_isolation_recurring_entries_delete=DELETE,tenant_isolation_recurring_entries_insert=INSERT," +
        "tenant_isolation_recurring_entries_read=SELECT,tenant_isolation_recurring_entries_update=UPDATE",
    );
  });

  it("financial_accounts, payment_methods e account_plans seguem sem policy de DELETE", () => {
    const [linha] = dados(`
      select 'R:' || count(*) from pg_policies
       where schemaname = 'public'
         and tablename in ('financial_accounts', 'payment_methods', 'account_plans')
         and permissive = 'PERMISSIVE'
         and cmd in ('DELETE', 'ALL');
    `);
    expect(linha).toBe("R:0");
  });
});
