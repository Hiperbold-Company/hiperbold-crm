import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * O CUSTO DO PRODUTO SÓ PARA GERENTE — TAMBÉM NO BANCO (migration 1068).
 *
 * A rota e a tela já cortavam `custo_cents` abaixo de gerente, mas o PostgREST
 * atende direto: com a anon key + o JWT dele, um atendente pedia
 * `select codigo, custo_cents` e lia a margem do catálogo inteiro. A policy de
 * leitura é da organização (quem atende PRECISA do catálogo), então o corte é
 * no PRIVILÉGIO: `authenticated` tem SELECT/INSERT/UPDATE coluna a coluna,
 * todas menos o custo, recalculados por `fn_catalogo_custo_so_para_gerente()`.
 *
 * O gerente também é `authenticated` no banco — e por isso também é recusado
 * aqui: ele lê e grava o custo pela ROTA, com o client de serviço depois da
 * checagem de papel. Conectar como `postgres` mediria nada (bypass de tudo):
 * é `set role authenticated` + `request.jwt.claims`, o caminho da produção.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error(
    "TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)",
  );
}
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    [
      "exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres",
      "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-",
    ],
    { input: script, encoding: "utf8" },
  ).trim();
}

function ultimaLinha(saida: string): string {
  return saida.split("\n").pop() ?? "";
}

/**
 * As linhas de resultado de um script com `begin … rollback`: o psql imprime as
 * etiquetas de comando (BEGIN, GRANT, ROLLBACK…) e a última linha não é a do select.
 */
function respostas(saida: string): string[] {
  return saida.split("\n").filter((l) => /^(true|false)(,(true|false))*$/.test(l));
}

/**
 * Roda `consulta` como o papel dado e devolve o SQLSTATE (ou `ok`). A prova é o
 * código do erro, não a ausência de linha: zero linhas por RLS e 42501 por
 * privilégio são desfechos diferentes, e só o segundo fecha a coluna.
 */
function sqlstateDe(papel: "authenticated" | "service_role", userId: string | null, consulta: string): string {
  return ultimaLinha(
    sql(`
      set role ${papel};
      ${userId ? `select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);` : ""}
      do $inv$ begin
        perform set_config('inv.code', 'ok', false);
        begin
          ${consulta};
        exception when others then
          perform set_config('inv.code', sqlstate, false);
        end;
      end $inv$;
      select current_setting('inv.code');
    `),
  );
}

const BASELINE = readFileSync(join(process.cwd(), "supabase", "baseline.sql"), "utf8");

/** O texto de um bloco rotulado do apêndice — o que o `update.sh` reaplica. */
function blocoDoBaseline(rotulo: string): string {
  const inicio = BASELINE.indexOf(rotulo);
  if (inicio === -1) throw new Error(`rótulo não encontrado no baseline: ${rotulo}`);
  if (BASELINE.indexOf(rotulo, inicio + 1) !== -1) throw new Error(`rótulo repetido: ${rotulo}`);
  const fim = BASELINE.indexOf("\n-- ---- ", inicio + rotulo.length);
  return BASELINE.slice(inicio, fim === -1 ? undefined : fim);
}

const BLOCO_FUNCAO = blocoDoBaseline("-- ---- o custo do produto só para gerente: a função (migration 1068) ----");
const BLOCO_CHAMADA = blocoDoBaseline("-- ---- o custo do produto só para gerente: a chamada (migration 1068) ----");

/** Privilégio de coluna de `authenticated`, em `t`/`f`, lido como superusuário. */
function privilegioDeColuna(coluna: string, privilegio: "SELECT" | "INSERT" | "UPDATE"): string {
  return ultimaLinha(
    sql(`select has_column_privilege('authenticated', 'public.catalog_products', '${coluna}', '${privilegio}');`),
  );
}

// UUIDs próprios: os arquivos de invariante compartilham a mesma base.
const ORG = "c0570000-0000-4000-8000-00000000000a";
const VIEWER = "c0570000-1111-4000-8000-000000000001";
const AGENT = "c0570000-1111-4000-8000-000000000002";
const MANAGER = "c0570000-1111-4000-8000-000000000003";

const LER_CUSTO = "perform custo_cents from public.catalog_products limit 1";
const LER_O_RESTO =
  "perform id, codigo, nome, preco_cents, tipo_de_preco, moeda, fotos, quantidade, ativo from public.catalog_products limit 1";

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${VIEWER}',  'custo-viewer@invariant.test'),
      ('${AGENT}',   'custo-agent@invariant.test'),
      ('${MANAGER}', 'custo-manager@invariant.test')
      on conflict (id) do nothing;

    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'custo-inv', 'Custo Invariant', 'Custo')
      on conflict (id) do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${VIEWER}',  '${ORG}', 'viewer',  now()),
      ('${AGENT}',   '${ORG}', 'agent',   now()),
      ('${MANAGER}', '${ORG}', 'manager', now())
      on conflict do nothing;

    insert into public.catalog_products (organization_id, codigo, nome, preco_cents, custo_cents)
    select '${ORG}', 'CUSTO-1', 'Produto com custo (invariante)', 10000, 6000
     where not exists (
       select 1 from public.catalog_products where organization_id = '${ORG}' and codigo = 'CUSTO-1'
     );
  `);
});

describe("catalog_products.custo_cents — fora do alcance de authenticated", () => {
  it.each([
    ["viewer", VIEWER],
    ["agent", AGENT],
    ["manager", MANAGER],
  ])("%s: ler o custo pelo PostgREST é recusado com 42501", (_papel, userId) => {
    expect(sqlstateDe("authenticated", userId, LER_CUSTO)).toBe("42501");
  });

  it.each([
    ["viewer", VIEWER],
    ["agent", AGENT],
    ["manager", MANAGER],
  ])("%s: as outras colunas continuam legíveis (controle positivo)", (_papel, userId) => {
    expect(sqlstateDe("authenticated", userId, LER_O_RESTO)).toBe("ok");
    const linhas = ultimaLinha(
      sql(`
        set role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
        select count(*) from public.catalog_products where organization_id = '${ORG}';
      `),
    );
    expect(Number(linhas)).toBeGreaterThan(0);
  });

  it("select * também é recusado — quem lê pelo navegador lista as colunas", () => {
    expect(sqlstateDe("authenticated", AGENT, "perform * from public.catalog_products limit 1")).toBe("42501");
  });

  it("manager não grava o custo pelo PostgREST (grava pela rota), mas grava o preço", () => {
    expect(
      sqlstateDe(
        "authenticated",
        MANAGER,
        `update public.catalog_products set custo_cents = 1 where organization_id = '${ORG}' and codigo = 'CUSTO-1'`,
      ),
    ).toBe("42501");
    expect(
      sqlstateDe(
        "authenticated",
        MANAGER,
        `insert into public.catalog_products (organization_id, codigo, nome, preco_cents, custo_cents)
           values ('${ORG}', 'CUSTO-FORJADO', 'x', 1, 1)`,
      ),
    ).toBe("42501");
    expect(
      sqlstateDe(
        "authenticated",
        MANAGER,
        `update public.catalog_products set preco_cents = 10001 where organization_id = '${ORG}' and codigo = 'CUSTO-1'`,
      ),
    ).toBe("ok");
    const custo = ultimaLinha(
      sql(`select custo_cents from public.catalog_products where organization_id = '${ORG}' and codigo = 'CUSTO-1';`),
    );
    expect(custo).toBe("6000");
  });

  it("service_role lê o custo (é por ela que a rota do gerente entrega)", () => {
    expect(sqlstateDe("service_role", null, LER_CUSTO)).toBe("ok");
    const custo = ultimaLinha(
      sql(`set role service_role;
           select custo_cents from public.catalog_products where organization_id = '${ORG}' and codigo = 'CUSTO-1';`),
    );
    expect(custo).toBe("6000");
  });
});

describe("os grants por coluna — estado da instalação", () => {
  it("toda coluna menos o custo tem SELECT, INSERT e UPDATE; o custo, nenhum", () => {
    const faltando = ultimaLinha(
      sql(`
        select coalesce(string_agg(a.attname || ':' || p.priv, ',' order by a.attname, p.priv), 'nenhuma')
          from pg_attribute a
          cross join (values ('SELECT'), ('INSERT'), ('UPDATE')) as p(priv)
         where a.attrelid = 'public.catalog_products'::regclass
           and a.attnum > 0 and not a.attisdropped
           and a.attname <> 'custo_cents'
           and not has_column_privilege('authenticated', a.attrelid, a.attnum, p.priv);
      `),
    );
    expect(faltando).toBe("nenhuma");
    // `fotos` nasce DEPOIS da varredura de anon (0390): é a coluna que uma chamada
    // posta cedo demais deixaria sem grant numa instalação nova.
    expect(privilegioDeColuna("fotos", "SELECT")).toBe("t");
    for (const priv of ["SELECT", "INSERT", "UPDATE"] as const) {
      expect(privilegioDeColuna("custo_cents", priv)).toBe("f");
    }
  });

  it("nada de privilégio de TABELA de leitura/escrita; DELETE fica de tabela (as travas do suporte o medem)", () => {
    const tabela = ultimaLinha(
      sql(`select has_table_privilege('authenticated', 'public.catalog_products', 'SELECT')
               || ',' || has_table_privilege('authenticated', 'public.catalog_products', 'INSERT')
               || ',' || has_table_privilege('authenticated', 'public.catalog_products', 'UPDATE')
               || ',' || has_table_privilege('authenticated', 'public.catalog_products', 'DELETE');`),
    );
    expect(tabela).toBe("false,false,false,true");
    const travas = ultimaLinha(
      sql(`select count(*) from pg_policies
            where schemaname = 'public' and tablename = 'catalog_products'
              and policyname in ('support_write_insert', 'support_write_update', 'support_write_delete');`),
    );
    expect(travas).toBe("3");
  });

  it("o catálogo não está em publicação de Realtime (o custo não sai por ali)", () => {
    const publicado = ultimaLinha(
      sql(`select count(*) from pg_publication_tables where schemaname = 'public' and tablename = 'catalog_products';`),
    );
    expect(publicado).toBe("0");
  });

  it("a função não é chamável por quem o PostgREST assume", () => {
    const exec = ultimaLinha(
      sql(`select string_agg(r || ':' || has_function_privilege(r, 'public.fn_catalogo_custo_so_para_gerente()', 'EXECUTE'), ',' order by r)
             from unnest(array['anon', 'authenticated', 'service_role']) as r;`),
    );
    expect(exec).toBe("anon:false,authenticated:false,service_role:false");
  });
});

describe("reaplicar e crescer não reabrem o custo", () => {
  it("o default ACL do Supabase + o grant da 0204 reaplicados, depois o apêndice: o custo continua fechado", () => {
    const saida = respostas(
      sql(`
        begin;
        -- O que um update encontra: o grant de TABELA do bloco da 0204 (reaplicado) e um
        -- grant de COLUNA esquecido no custo.
        grant all on public.catalog_products to authenticated;
        grant select (custo_cents), update (custo_cents) on public.catalog_products to authenticated;
        ${BLOCO_FUNCAO}
        ${BLOCO_CHAMADA}
        select has_column_privilege('authenticated', 'public.catalog_products', 'custo_cents', 'SELECT')
            || ',' || has_column_privilege('authenticated', 'public.catalog_products', 'custo_cents', 'UPDATE')
            || ',' || has_column_privilege('authenticated', 'public.catalog_products', 'preco_cents', 'SELECT')
            || ',' || has_table_privilege('authenticated', 'public.catalog_products', 'DELETE');
        rollback;
      `),
    );
    expect(saida).toEqual(["false,false,true,true"]);
  });

  it("o controle: sem o apêndice, aquele estado LÊ o custo (a sonda enxerga o defeito)", () => {
    const saida = respostas(
      sql(`
        begin;
        grant all on public.catalog_products to authenticated;
        select has_column_privilege('authenticated', 'public.catalog_products', 'custo_cents', 'SELECT')::text;
        rollback;
      `),
    );
    expect(saida).toEqual(["true"]);
  });

  it("coluna nova não reabre o custo, e a função a alcança sem lista fixa", () => {
    const saida = respostas(
      sql(`
        begin;
        alter table public.catalog_products add column inv_coluna_futura text;
        select has_column_privilege('authenticated', 'public.catalog_products', 'custo_cents', 'SELECT')
            || ',' || has_column_privilege('authenticated', 'public.catalog_products', 'inv_coluna_futura', 'SELECT');
        select public.fn_catalogo_custo_so_para_gerente();
        select has_column_privilege('authenticated', 'public.catalog_products', 'custo_cents', 'SELECT')
            || ',' || has_column_privilege('authenticated', 'public.catalog_products', 'inv_coluna_futura', 'SELECT');
        rollback;
      `),
    );
    // Antes da função: a coluna nova nasce sem grant (por isso a função) e o custo
    // segue fechado. Depois: custo fechado, coluna nova legível.
    expect(saida).toEqual(["false,false", "false,true"]);
  });
});
