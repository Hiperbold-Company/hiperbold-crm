/**
 * Migration 1075: cinco sobras de segurança, contra o banco que o self-host instala.
 *
 * 1. `fn_definir_servidor_mcp_externo` não aceita mais o admin da organização.
 * 2. `fn_modelo_de_proposta_ocultar` acrescenta/tira o slug dentro do banco, com a linha travada.
 * 3. Nenhuma tabela de `public` dá REFERENCES, TRIGGER ou TRUNCATE a `anon`/`authenticated`, nem a
 *    criada depois (o prelude de `scripts/test-db.sh` reproduz o default ACL do Supabase).
 * 4. `fn_modulo_dados_compilar` recusa nome de tabela acima de 63 bytes.
 *
 * Roda via `pnpm test:db tests/invariants/sobras-de-seguranca.test.ts`.
 */
import { createHash, randomUUID } from "node:crypto";
import pg, { type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

if (!process.env.TEST_DB_PORT) throw new Error("TEST_DB_PORT ausente — execute pnpm test:db");
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 4,
});

const org = randomUUID();
const ADMIN_DA_ORG = randomUUID();
const ADMIN_PLATAFORMA = randomUUID();
const SUPORTE_LEITURA = randomUUID();
const ASSINATURA_MCP = "public.fn_definir_servidor_mcp_externo(uuid,text,bytea,bytea,bytea,text)";
const ASSINATURA_SETTING = "public.fn_atualizar_setting_da_organizacao(uuid,text[],jsonb)";
const ASSINATURA_OCULTAR = "public.fn_modelo_de_proposta_ocultar(uuid,text,boolean)";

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

/** Entra como `authenticated` com o JWT do usuário, depois de dar EXECUTE (só nesta transação). */
async function comoUsuario(c: PoolClient, usuario: string, assinaturas: string[]): Promise<void> {
  for (const a of assinaturas) await c.query(`grant execute on function ${a} to authenticated`);
  await c.query("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ sub: usuario, role: "authenticated", aal: "aal1" }),
  ]);
  await c.query("set local role authenticated");
}

async function ocultos(): Promise<unknown> {
  const { rows } = await pool.query("select settings from organizations where id=$1", [org]);
  return (rows[0].settings as { proposals?: { modelos_ocultos?: unknown } }).proposals
    ?.modelos_ocultos;
}
async function ocultar(slug: string, sim: boolean, organizationId = org): Promise<number> {
  const { rows } = await pool.query("select public.fn_modelo_de_proposta_ocultar($1,$2,$3) as n", [
    organizationId,
    slug,
    sim,
  ]);
  return rows[0].n as number;
}

beforeAll(async () => {
  await pool.query(
    "insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Teste','Teste')",
    [org],
  );
  for (const u of [ADMIN_DA_ORG, ADMIN_PLATAFORMA, SUPORTE_LEITURA]) {
    await pool.query(
      "insert into auth.users(id, email) values ($1, $2) on conflict (id) do nothing",
      [u, `${u}@sobras.test`],
    );
  }
  await pool.query(
    "insert into public.user_organizations(user_id, organization_id, role, accepted_at) values ($1,$2,'admin',now())",
    [ADMIN_DA_ORG, org],
  );
  await pool.query(
    `insert into public.platform_admins(user_id, granted_by, scope, mfa_required, reason)
     values ($1, $1, 'full', false, 'sobras de segurança'), ($2, $1, 'support_readonly', false, 'sobras de segurança')
     on conflict (user_id) do nothing`,
    [ADMIN_PLATAFORMA, SUPORTE_LEITURA],
  );
});
beforeEach(async () => {
  await pool.query(
    `update organizations set settings='{"proposals":{"enabled":true}}'::jsonb, mcp_externo_chave_encrypted=null,
            mcp_externo_chave_iv=null, mcp_externo_chave_tag=null, mcp_externo_chave_last4=null where id=$1`,
    [org],
  );
});
afterAll(async () => {
  await pool.end();
});

describe("1. servidor MCP externo: só servidor ou admin de plataforma", () => {
  const chamar = (c: PoolClient | pg.Pool) =>
    c.query(
      "select public.fn_definir_servidor_mcp_externo($1,'https://mcp.exemplo.test',decode('aa','hex'),decode('bb','hex'),decode('cc','hex'),'1234') n",
      [org],
    );

  it("o servidor (service role / conexão direta) grava", async () => {
    const { rows } = await chamar(pool);
    expect(rows[0].n).toBe(1);
  });

  it("admin da organização recebe 42501 — e o MESMO ator passa no núcleo comum (controle)", async () => {
    await naTransacao(async (c) => {
      await comoUsuario(c, ADMIN_DA_ORG, [ASSINATURA_MCP, ASSINATURA_SETTING]);
      await c.query("savepoint s");
      await expect(chamar(c)).rejects.toMatchObject({
        code: "42501",
        message: "servidor_mcp_externo_sem_permissao",
      });
      await c.query("rollback to savepoint s");
      const { rows } = await c.query(
        "select public.fn_atualizar_setting_da_organizacao($1, array['x'], '1'::jsonb) n",
        [org],
      );
      expect(rows[0].n).toBe(1);
    });
  });

  it("admin de plataforma full grava; suporte somente leitura não", async () => {
    await naTransacao(async (c) => {
      await comoUsuario(c, ADMIN_PLATAFORMA, [ASSINATURA_MCP]);
      expect((await chamar(c)).rows[0].n).toBe(1);
    });
    await naTransacao(async (c) => {
      await comoUsuario(c, SUPORTE_LEITURA, [ASSINATURA_MCP]);
      await expect(chamar(c)).rejects.toMatchObject({ code: "42501" });
    });
  });
});

describe("2. fn_modelo_de_proposta_ocultar", () => {
  it("duas chamadas em sequência preservam as duas; repetir não duplica; as outras chaves ficam", async () => {
    expect(await ocultar("ecommerce", true)).toBe(1);
    expect(await ocultar("automacao", true)).toBe(1);
    expect(await ocultar("ecommerce", true)).toBe(1);
    expect(await ocultos()).toEqual(["ecommerce", "automacao"]);
    const { rows } = await pool.query(
      "select settings->'proposals'->'enabled' as e from organizations where id=$1",
      [org],
    );
    expect(rows[0].e).toBe(true);
  });

  it("mostrar tira só o slug pedido; mostrar o que não está oculto é no-op", async () => {
    await ocultar("ecommerce", true);
    await ocultar("automacao", true);
    await ocultar("ecommerce", false);
    await ocultar("site_institucional", false);
    expect(await ocultos()).toEqual(["automacao"]);
  });

  it("duas ações simultâneas não se perdem", async () => {
    await Promise.all([
      ocultar("ecommerce", true),
      ocultar("automacao", true),
      ocultar("site_institucional", true),
    ]);
    expect(((await ocultos()) as string[]).slice().sort()).toEqual([
      "automacao",
      "ecommerce",
      "site_institucional",
    ]);
  });

  it("lista suja (não-array, itens que não são texto, repetidos) é saneada", async () => {
    await pool.query(
      `update organizations set settings='{"proposals":{"modelos_ocultos":["a1",3,"a1",null]}}' where id=$1`,
      [org],
    );
    await ocultar("b2", true);
    expect(await ocultos()).toEqual(["a1", "b2"]);
    await pool.query(
      `update organizations set settings='{"proposals":{"modelos_ocultos":"x"}}' where id=$1`,
      [org],
    );
    await ocultar("b2", true);
    expect(await ocultos()).toEqual(["b2"]);
  });

  it.each(["../etc", "Ecommerce", "a b", "", "a/b", "x".repeat(101)])(
    "recusa slug inválido %j sem gravar",
    async (slug) => {
      await expect(ocultar(slug, true)).rejects.toThrow("modelo_de_proposta_slug_invalido");
      expect(await ocultos()).toBeUndefined();
    },
  );

  it("organização inexistente devolve 0", async () => {
    expect(await ocultar("ecommerce", true, randomUUID())).toBe(0);
  });

  it("só o servidor executa", async () => {
    const { rows } = await pool.query(
      `select has_function_privilege('anon',$1,'execute') a, has_function_privilege('authenticated',$1,'execute') m,
              has_function_privilege('service_role',$1,'execute') s`,
      [ASSINATURA_OCULTAR],
    );
    expect(rows[0]).toEqual({ a: false, m: false, s: true });
  });
});

describe("3. REFERENCES, TRIGGER e TRUNCATE fora de anon e authenticated", () => {
  const PROIBIDOS = `
    select c.oid::regclass::text tabela, a.grantee::regrole::text papel, a.privilege_type
      from pg_class c join pg_namespace n on n.oid = c.relnamespace, aclexplode(c.relacl) a
     where n.nspname = 'public' and c.relkind in ('r','p','v','m','f')
       and a.grantee in ('anon'::regrole, 'authenticated'::regrole)
       and a.privilege_type in ('REFERENCES','TRIGGER','TRUNCATE')`;

  it("zero tabelas de public com os três para anon ou authenticated", async () => {
    const { rows } = await pool.query(PROIBIDOS);
    expect(rows).toEqual([]);
  });

  it("o resto não foi revogado: authenticated segue com SELECT em tabelas de public", async () => {
    const { rows } = await pool.query(
      `select count(*)::int n from pg_class c join pg_namespace ns on ns.oid = c.relnamespace, aclexplode(c.relacl) a
        where ns.nspname = 'public' and c.relkind in ('r','p') and a.grantee = 'authenticated'::regrole
          and a.privilege_type in ('SELECT','INSERT','UPDATE','DELETE')`,
    );
    // (contacts usa grant por coluna, por isso a régua é a contagem de tabelas, não uma tabela fixa)
    expect(rows[0].n).toBeGreaterThan(50);
  });

  it("tabela criada DEPOIS nasce sem os três, e o default ACL ainda concede o resto (a régua mede o Supabase)", async () => {
    await naTransacao(async (c) => {
      await c.query("create table public.sonda_1075_nasce_depois (id int)");
      const r = await c.query(
        `select has_table_privilege('authenticated','public.sonda_1075_nasce_depois','SELECT') sel,
                has_table_privilege('anon','public.sonda_1075_nasce_depois','REFERENCES') a_ref,
                has_table_privilege('anon','public.sonda_1075_nasce_depois','TRIGGER') a_trg,
                has_table_privilege('anon','public.sonda_1075_nasce_depois','TRUNCATE') a_trn,
                has_table_privilege('authenticated','public.sonda_1075_nasce_depois','REFERENCES') m_ref,
                has_table_privilege('authenticated','public.sonda_1075_nasce_depois','TRIGGER') m_trg,
                has_table_privilege('authenticated','public.sonda_1075_nasce_depois','TRUNCATE') m_trn`,
      );
      expect(r.rows[0]).toEqual({
        sel: true,
        a_ref: false,
        a_trg: false,
        a_trn: false,
        m_ref: false,
        m_trg: false,
        m_trn: false,
      });
    });
  });

  it("o default ACL de tabelas do postgres em public não traz x, t nem D para anon/authenticated", async () => {
    const { rows } = await pool.query(
      `select a.grantee::regrole::text papel, a.privilege_type
         from pg_default_acl d, aclexplode(d.defaclacl) a
        where d.defaclobjtype = 'r' and d.defaclnamespace = 'public'::regnamespace
          and d.defaclrole = 'postgres'::regrole
          and a.grantee in ('anon'::regrole, 'authenticated'::regrole)`,
    );
    const tipos = new Set(rows.map((r) => r.privilege_type as string));
    expect(tipos.has("SELECT")).toBe(true);
    for (const p of ["REFERENCES", "TRIGGER", "TRUNCATE"]) expect(tipos.has(p)).toBe(false);
  });
});

describe("4. nome de tabela de módulo acima de 63 bytes", () => {
  function manifesto(publisher: string, name: string, slug: string) {
    return {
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
        title: { "pt-BR": "M" },
        summary: { "pt-BR": "M" },
        category: "productivity",
        icon: "ListChecks",
      },
      configuration: {},
      contributions: {},
      data: {
        mode: "declarado",
        objetos: [
          {
            slug,
            rotulo: { "pt-BR": "O" },
            campos: [{ slug: "nota", tipo: "texto", obrigatorio: true }],
          },
        ],
      },
    };
  }
  async function compilar(c: PoolClient, m: unknown) {
    const doc = JSON.stringify(m);
    const r = await c.query<{ id: string }>(
      `insert into public.extension_artifacts(sha256, byte_length, manifest, document)
       values ($1, $2, $3::jsonb, $3) on conflict (sha256) do update set byte_length = excluded.byte_length returning id`,
      [createHash("sha256").update(doc).digest("hex"), Buffer.byteLength(doc), doc],
    );
    return c.query<{ resultado: { tabelas: string[] } }>(
      "select public.fn_modulo_dados_compilar($1) resultado",
      [r.rows[0]!.id],
    );
  }
  const P = "p".repeat(20);
  const N = "n".repeat(20);

  it("63 bytes compila com o nome inteiro", async () => {
    await naTransacao(async (c) => {
      const res = await compilar(c, manifesto(P, N, "s".repeat(19)));
      expect(res.rows[0]!.resultado.tabelas).toEqual([`m_${P}_${N}_${"s".repeat(19)}`]);
    });
  });

  it("64 bytes é recusado com o nome do problema, sem criar tabela truncada", async () => {
    await naTransacao(async (c) => {
      await c.query("savepoint s");
      await expect(compilar(c, manifesto(P, N, "s".repeat(20)))).rejects.toMatchObject({
        message: "modulo_nome_de_tabela_longo_demais",
      });
      await c.query("rollback to savepoint s");
      const { rows } = await c.query("select to_regclass($1) t", [
        `public.m_${P}_${N}_${"s".repeat(19)}`,
      ]);
      expect(rows[0].t).toBeNull();
    });
  });
});
