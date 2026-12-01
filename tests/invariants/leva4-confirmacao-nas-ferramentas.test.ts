/**
 * Confirmação nas ferramentas da IA (Leva 4, migration 1049) medida no banco instalado pelo
 * baseline:
 *
 * - `ai_tools_confirmacao` e `ai_tool_confirmations`: RLS por organização (o membro lê só as da
 *   própria), authenticated só lê, anon nada, escrita só do service role;
 * - uma pendente por organização + ferramenta + argumentos + contato; a decidida libera outra;
 * - a trava da aprovação (update condicionado a status pending e à revisão) só deixa UM ganhar;
 * - anonimizar o contato apaga as chamadas dele e as das conversas dele, e só as dele;
 * - a função do gatilho não é executável por anon/authenticated.
 */
import { randomUUID } from "node:crypto";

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
const contatoA2 = randomUUID();
const contatoB = randomUUID();
const HASH_1 = "a".repeat(64);
const HASH_2 = "b".repeat(64);

beforeAll(async () => {
  for (const [o, u, c] of [
    [orgA, userA, contatoA],
    [orgB, userB, contatoB],
  ] as const) {
    await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Teste','Teste')", [o]);
    await pool.query("insert into auth.users(id,email) values($1::uuid, $1::text || '@invariant.test')", [u]);
    await pool.query(
      "insert into user_organizations(user_id,organization_id,role,accepted_at) values($1,$2,'manager',now())",
      [u, o],
    );
    await pool.query("insert into contacts(id,organization_id,display_name) values($1,$2,'Contato Invariante')", [c, o]);
  }
  await pool.query("insert into contacts(id,organization_id,display_name) values($1,$2,'Outro Contato')", [contatoA2, orgA]);
  await pool.query("insert into ai_tools_confirmacao(organization_id,tool_name) values($1,'crm_create_lead'),($2,'crm_update_lead')", [
    orgA,
    orgB,
  ]);
  await pool.query(
    "insert into ai_tool_confirmations(organization_id,tool_name,args,args_hash,contact_id) values($1,'crm_create_lead','{\"title\":\"A\"}',$2,$3)",
    [orgA, HASH_1, contatoA],
  );
  await pool.query(
    "insert into ai_tool_confirmations(organization_id,tool_name,args,args_hash,contact_id) values($1,'crm_update_lead','{}',$2,$3)",
    [orgB, HASH_1, contatoB],
  );
});
afterAll(async () => {
  await pool.end();
});

const contarComo = async (userId: string, tabela: string): Promise<string[]> => {
  const cliente = await pool.connect();
  try {
    await cliente.query("begin");
    await cliente.query("set local role authenticated");
    await cliente.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId })]);
    const { rows } = await cliente.query<{ organization_id: string }>(
      `select organization_id from public.${tabela} where organization_id in ($1, $2)`,
      [orgA, orgB],
    );
    return [...new Set(rows.map((r) => r.organization_id))];
  } finally {
    await cliente.query("rollback");
    cliente.release();
  }
};

describe("1049: privilégios e RLS", () => {
  it("as duas tabelas nascem com RLS; authenticated só lê; anon nada; service_role escreve", async () => {
    const { rows } = await pool.query(`select
      (select relrowsecurity from pg_class where oid = 'public.ai_tools_confirmacao'::regclass) as rls_marcas,
      (select relrowsecurity from pg_class where oid = 'public.ai_tool_confirmations'::regclass) as rls_chamadas,
      has_table_privilege('anon','public.ai_tools_confirmacao','select') as anon_marcas,
      has_table_privilege('anon','public.ai_tool_confirmations','select') as anon_chamadas,
      has_table_privilege('authenticated','public.ai_tools_confirmacao','select') as membro_le_marcas,
      has_table_privilege('authenticated','public.ai_tools_confirmacao','insert') as membro_insere_marcas,
      has_table_privilege('authenticated','public.ai_tools_confirmacao','delete') as membro_apaga_marcas,
      has_table_privilege('authenticated','public.ai_tool_confirmations','select') as membro_le_chamadas,
      has_table_privilege('authenticated','public.ai_tool_confirmations','insert') as membro_insere_chamadas,
      has_table_privilege('authenticated','public.ai_tool_confirmations','update') as membro_altera_chamadas,
      has_table_privilege('authenticated','public.ai_tool_confirmations','delete') as membro_apaga_chamadas,
      has_table_privilege('service_role','public.ai_tools_confirmacao','insert') as servidor_marca,
      has_table_privilege('service_role','public.ai_tool_confirmations','update') as servidor_decide`);
    expect(rows[0]).toEqual({
      rls_marcas: true,
      rls_chamadas: true,
      anon_marcas: false,
      anon_chamadas: false,
      membro_le_marcas: true,
      membro_insere_marcas: false,
      membro_apaga_marcas: false,
      membro_le_chamadas: true,
      membro_insere_chamadas: false,
      membro_altera_chamadas: false,
      membro_apaga_chamadas: false,
      servidor_marca: true,
      servidor_decide: true,
    });
  });

  it("cada membro lê só as marcas e as chamadas da própria organização", async () => {
    expect(await contarComo(userA, "ai_tools_confirmacao")).toEqual([orgA]);
    expect(await contarComo(userB, "ai_tools_confirmacao")).toEqual([orgB]);
    expect(await contarComo(userA, "ai_tool_confirmations")).toEqual([orgA]);
    expect(await contarComo(userB, "ai_tool_confirmations")).toEqual([orgB]);
  });

  it("a função do gatilho de anonimização não é executável por anon nem authenticated", async () => {
    const { rows } = await pool.query(`select
      has_function_privilege('anon','public.fn_apaga_confirmacoes_de_ferramenta_de_contato_anonimizado()','execute') as anon,
      has_function_privilege('authenticated','public.fn_apaga_confirmacoes_de_ferramenta_de_contato_anonimizado()','execute') as membro`);
    expect(rows[0]).toEqual({ anon: false, membro: false });
  });
});

describe("1049: a fila", () => {
  it("uma pendente por organização + ferramenta + argumentos + contato; argumento ou contato diferente é outra", async () => {
    await expect(
      pool.query(
        "insert into ai_tool_confirmations(organization_id,tool_name,args,args_hash,contact_id) values($1,'crm_create_lead','{}',$2,$3)",
        [orgA, HASH_1, contatoA],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    const cliente = await pool.connect();
    try {
      await cliente.query("begin");
      await cliente.query(
        "insert into ai_tool_confirmations(organization_id,tool_name,args,args_hash,contact_id) values($1,'crm_create_lead','{}',$2,$3)",
        [orgA, HASH_2, contatoA],
      );
      await cliente.query(
        "insert into ai_tool_confirmations(organization_id,tool_name,args,args_hash,contact_id) values($1,'crm_create_lead','{}',$2,$3)",
        [orgA, HASH_1, contatoA2],
      );
      // Sem contato (turno sem cliente) também tem uma pendente só.
      await cliente.query(
        "insert into ai_tool_confirmations(organization_id,tool_name,args,args_hash) values($1,'crm_create_lead','{}',$2)",
        [orgA, HASH_1],
      );
      await expect(
        cliente.query(
          "insert into ai_tool_confirmations(organization_id,tool_name,args,args_hash) values($1,'crm_create_lead','{}',$2)",
          [orgA, HASH_1],
        ),
      ).rejects.toMatchObject({ code: "23505" });
    } finally {
      await cliente.query("rollback");
      cliente.release();
    }
  });

  it("status, forma do hash e decisão coerente são checados no banco", async () => {
    for (const [sqlTexto, args] of [
      ["insert into ai_tool_confirmations(organization_id,tool_name,args_hash,status) values($1,'x',$2,'aprovada')", [orgA, HASH_2]],
      ["insert into ai_tool_confirmations(organization_id,tool_name,args_hash) values($1,'x','nao-e-hash')", [orgA]],
      ["insert into ai_tool_confirmations(organization_id,tool_name,args_hash,status) values($1,'x',$2,'approved')", [orgA, HASH_2]],
      ["insert into ai_tool_confirmations(organization_id,tool_name,args_hash,args) values($1,'x',$2,'[1]')", [orgA, HASH_2]],
    ] as const) {
      await expect(pool.query(sqlTexto, [...args])).rejects.toMatchObject({ code: "23514" });
    }
  });

  it("a trava da aprovação: duas decisões concorrentes, uma só muda a linha; revisão velha não muda nada", async () => {
    const { rows } = await pool.query<{ id: string }>(
      "select id from ai_tool_confirmations where organization_id=$1 and contact_id=$2 and status='pending'",
      [orgA, contatoA],
    );
    const id = rows[0]?.id;
    expect(id).toBeTruthy();
    const decidir = (revisao: string, status: string) =>
      pool.query(
        "update ai_tool_confirmations set status=$3, decided_at=now() where id=$1 and status='pending' and args_hash=$2 returning id",
        [id, revisao, status],
      );
    expect((await decidir(HASH_2, "approved")).rowCount).toBe(0);
    const [r1, r2] = await Promise.all([decidir(HASH_1, "approved"), decidir(HASH_1, "dismissed")]);
    expect((r1.rowCount ?? 0) + (r2.rowCount ?? 0)).toBe(1);
    // Decidida, libera uma nova pendente igual.
    await pool.query(
      "insert into ai_tool_confirmations(organization_id,tool_name,args,args_hash,contact_id) values($1,'crm_create_lead','{}',$2,$3)",
      [orgA, HASH_1, contatoA],
    );
  });
});

describe("1049: LGPD apaga as chamadas do contato anonimizado", () => {
  it("anonimizar o contato apaga as dele (contato e conversa) e deixa as de outros contatos", async () => {
    const cliente = await pool.connect();
    try {
      await cliente.query("begin");
      const conversa = randomUUID();
      const sessao = randomUUID();
      await cliente.query(
        "insert into channel_sessions(id,organization_id,webhook_secret_encrypted,waha_session_name) values($1,$2,'\\x00',$3)",
        [sessao, orgA, `leva4-${sessao}`],
      );
      await cliente.query(
        "insert into conversations(id,organization_id,contact_id,channel_session_id) values($1,$2,$3,$4)",
        [conversa, orgA, contatoA, sessao],
      );
      await cliente.query(
        "insert into ai_tool_confirmations(organization_id,tool_name,args,args_hash,conversation_id) values($1,'lgpd-conversa','{}',$2,$3)",
        [orgA, HASH_2, conversa],
      );
      await cliente.query(
        "insert into ai_tool_confirmations(organization_id,tool_name,args,args_hash,contact_id) values($1,'lgpd-outro','{}',$2,$3)",
        [orgA, HASH_2, contatoA2],
      );
      await cliente.query("update contacts set is_anonymized = true, anonymized_at = now() where id = $1", [contatoA]);
      const { rows } = await cliente.query<{ tool_name: string }>(
        "select tool_name from ai_tool_confirmations where organization_id = $1 order by tool_name",
        [orgA],
      );
      expect(rows.map((r) => r.tool_name)).toEqual(["lgpd-outro"]);
      const { rows: daB } = await cliente.query("select 1 from ai_tool_confirmations where organization_id = $1", [orgB]);
      expect(daB).toHaveLength(1);
    } finally {
      await cliente.query("rollback");
      cliente.release();
    }
  });
});

describe("1049: visibilidade por atendente nas duas filas de sugestão da IA", () => {
  it("agent em visão restrita não lê a linha de conversa que não vê; quem tem visão total lê", async () => {
    const cliente = await pool.connect();
    const agente = randomUUID();
    const convDele = randomUUID();
    const convAlheia = randomUUID();
    const sessao = randomUUID();
    try {
      await cliente.query("begin");
      // Fixture sem gatilhos (o que se mede é a policy, não a atribuição).
      await cliente.query("set local session_replication_role = replica");
      await cliente.query("insert into auth.users(id,email) values($1::uuid, $1::text || '@invariant.test')", [agente]);
      await cliente.query(
        "insert into user_organizations(user_id,organization_id,role,accepted_at) values($1,$2,'agent',now())",
        [agente, orgA],
      );
      await cliente.query(
        "insert into channel_sessions(id,organization_id,webhook_secret_encrypted,waha_session_name) values($1,$2,'\\x00',$3)",
        [sessao, orgA, `leva4-vis-${sessao}`],
      );
      await cliente.query(
        `insert into conversations(id,organization_id,contact_id,channel_session_id,status,assigned_to_user_id)
         values ($1,$3,$4,$5,'claimed',$6), ($2,$3,$8,$5,'claimed',$7)`,
        // Um contato por conversa: a conversa é única por contato + sessão.
        [convDele, convAlheia, orgA, contatoA, sessao, agente, userA, contatoA2],
      );
      await cliente.query(
        `insert into ai_tool_confirmations(organization_id,tool_name,args,args_hash,conversation_id)
         values ($1,'vis-dele','{}',$2,$3), ($1,'vis-alheia','{}',$2,$4)`,
        [orgA, HASH_2, convDele, convAlheia],
      );
      await cliente.query(
        `insert into ai_tag_suggestions(organization_id,conversation_id,tag)
         values ($1,$2,'vis-dele'), ($1,$3,'vis-alheia')`,
        [orgA, convDele, convAlheia],
      );
      await cliente.query("set local session_replication_role = origin");
      await cliente.query(
        `update organizations set settings = jsonb_set(coalesce(settings,'{}'::jsonb), '{visibility_mode}', '"own"') where id = $1`,
        [orgA],
      );

      await cliente.query("set local role authenticated");
      const ler = async (usuario: string) => {
        await cliente.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: usuario })]);
        const { rows: f } = await cliente.query<{ v: string }>(
          "select tool_name as v from public.ai_tool_confirmations where tool_name like 'vis-%' order by 1",
        );
        const { rows: e } = await cliente.query<{ v: string }>(
          "select tag as v from public.ai_tag_suggestions where tag like 'vis-%' order by 1",
        );
        return { ferramentas: f.map((r) => r.v), etiquetas: e.map((r) => r.v) };
      };

      expect(await ler(agente)).toEqual({ ferramentas: ["vis-dele"], etiquetas: ["vis-dele"] });
      // userA é manager da org A: visão total.
      expect(await ler(userA)).toEqual({ ferramentas: ["vis-alheia", "vis-dele"], etiquetas: ["vis-alheia", "vis-dele"] });
      // E a policy é a restritiva de SELECT com o atalho na frente, nas duas tabelas.
      await cliente.query("reset role");
      const { rows } = await cliente.query<{ t: string }>(
        `select tablename || '|' || permissive || '|' || cmd || '|' ||
           (position('fn_orgs_com_visao_total' in qual) between 1 and position('fn_registro_filho_visivel' in qual)) as t
           from pg_policies where schemaname='public' and policyname='visibilidade_por_atendente'
            and tablename in ('ai_tool_confirmations','ai_tag_suggestions') order by 1`,
      );
      expect(rows.map((r) => r.t)).toEqual([
        "ai_tag_suggestions|RESTRICTIVE|SELECT|true",
        "ai_tool_confirmations|RESTRICTIVE|SELECT|true",
      ]);
    } finally {
      await cliente.query("rollback");
      cliente.release();
    }
  });
});
