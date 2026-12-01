/**
 * Ações da IA (Leva 3, migrations 1043 e 1044) medidas no banco instalado pelo baseline.
 *
 * - `ai_skills_desligadas`: o `loadSkills` REAL (o que o turno do agente chama) deixa de
 *   carregar a skill desligada, por NOME — a cópia da organização e o fallback de plataforma
 *   de mesmo nome. A outra organização segue vendo a skill. Ninguém além do service role
 *   escreve na tabela; o membro só lê a da própria organização.
 * - `fn_usos_de_skills_no_mes`: conta turnos (job distinto) com `trigger = 'hard'`, desde o
 *   início pedido, só da organização pedida; só service_role executa.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadSkills } from "@/lib/agent-engine/agent/skills";

import { countAs, GOV_MANAGER, GOV_ORG, seedGov, sql } from "./gov-helpers";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 2,
});
beforeAll(() => seedGov());
afterAll(async () => {
  sql(`delete from public.ai_skills_desligadas where skill_name like 'rls-leva3-%';`);
  await pool.end();
});

const ORG_A = "00000000-0000-0000-0000-0000000043a1";
const ORG_B = "00000000-0000-0000-0000-0000000043b1";

describe("ai_skills_desligadas (migration 1043)", () => {
  it("existe com RLS ligada; authenticated só lê; anon nada; service_role escreve", () => {
    const out = sql(`
      select
        (select relrowsecurity from pg_class where oid = 'public.ai_skills_desligadas'::regclass),
        has_table_privilege('anon', 'public.ai_skills_desligadas', 'select'),
        has_table_privilege('authenticated', 'public.ai_skills_desligadas', 'select'),
        has_table_privilege('authenticated', 'public.ai_skills_desligadas', 'insert'),
        has_table_privilege('authenticated', 'public.ai_skills_desligadas', 'delete'),
        has_table_privilege('service_role', 'public.ai_skills_desligadas', 'insert'),
        has_table_privilege('service_role', 'public.ai_skills_desligadas', 'delete');
    `).trim();
    expect(out).toBe("t|f|t|f|f|t|t");
  });

  it("o membro lê só as ações desligadas da própria organização", () => {
    sql(`
      set session_replication_role = replica;
      insert into public.ai_skills_desligadas (organization_id, skill_name) values
        ('${GOV_ORG}', 'rls-leva3-minha'),
        ('${ORG_B}', 'rls-leva3-alheia')
      on conflict do nothing;
    `);
    expect(
      countAs(GOV_MANAGER, "select count(*) from public.ai_skills_desligadas where skill_name like 'rls-leva3-%';"),
    ).toBe(1);
  });

  it("loadSkills tira a skill desligada por nome (cópia da org E fallback de plataforma) só na organização que desligou", async () => {
    const sufixo = randomUUID().slice(0, 8);
    const copia = `acao-copia-${sufixo}`;
    const soPlataforma = `acao-plataforma-${sufixo}`;
    const intocada = `acao-intocada-${sufixo}`;
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local session_replication_role = replica"); // sem FKs: só o que loadSkills lê
      const versao = async (org: string | null, nome: string): Promise<string> => {
        const { rows } = await c.query<{ id: string }>(
          `insert into public.skill_versions (organization_id, name, description, body, matcher)
           values ($1, $2, 'd', 'b', '{"any_keywords":["x"]}') returning id`,
          [org, nome],
        );
        const id = rows[0]?.id;
        if (!id) throw new Error("insert em skill_versions não devolveu id");
        await c.query(`insert into public.skill_pointers (organization_id, name, version_id) values ($1, $2, $3)`, [
          org,
          nome,
          id,
        ]);
        return id;
      };
      // `copia`: existe na plataforma E como cópia da org A. Desligar tem de tirar as duas.
      await versao(null, copia);
      await versao(ORG_A, copia);
      await versao(null, soPlataforma);
      await versao(null, intocada);
      await c.query(`insert into public.ai_skills_desligadas (organization_id, skill_name) values ($1, $2), ($1, $3)`, [
        ORG_A,
        copia,
        soPlataforma,
      ]);

      const nomesA = (await loadSkills(c, ORG_A)).map((s) => s.name);
      const nomesB = (await loadSkills(c, ORG_B)).map((s) => s.name);

      expect(nomesA).not.toContain(copia);
      expect(nomesA).not.toContain(soPlataforma);
      expect(nomesA).toContain(intocada);
      // Outra organização não é afetada.
      expect(nomesB).toEqual(expect.arrayContaining([copia, soPlataforma, intocada]));

      // Ligar de novo = apagar a linha; a cópia da org volta (e vence a de plataforma).
      await c.query(`delete from public.ai_skills_desligadas where organization_id = $1 and skill_name = $2`, [
        ORG_A,
        copia,
      ]);
      const deNovo = await loadSkills(c, ORG_A);
      expect(deNovo.map((s) => s.name)).toContain(copia);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});

describe("fn_usos_de_skills_no_mes (migration 1044)", () => {
  it("só service_role executa; anon, authenticated e public não", () => {
    const out = sql(`
      select
        has_function_privilege('anon', 'public.fn_usos_de_skills_no_mes(uuid, timestamptz)', 'execute'),
        has_function_privilege('authenticated', 'public.fn_usos_de_skills_no_mes(uuid, timestamptz)', 'execute'),
        has_function_privilege('service_role', 'public.fn_usos_de_skills_no_mes(uuid, timestamptz)', 'execute');
    `).trim();
    expect(out).toBe("f|f|t");
  });

  it("conta turnos distintos com hard, na janela, só da organização pedida", () => {
    const out = sql(`
      begin;
      set local session_replication_role = replica;
      insert into public.skill_activations (organization_id, skill_name, trigger, job_id, created_at) values
        ('${ORG_A}', 'frete', 'hard', '00000000-0000-0000-0000-00000000a001', now() - interval '1 day'),
        ('${ORG_A}', 'frete', 'hard', '00000000-0000-0000-0000-00000000a001', now() - interval '1 day'), -- retry do mesmo turno
        ('${ORG_A}', 'frete', 'hard', '00000000-0000-0000-0000-00000000a002', now() - interval '2 days'),
        ('${ORG_A}', 'frete', 'probe', '00000000-0000-0000-0000-00000000a003', now() - interval '1 day'),
        ('${ORG_A}', 'frete', 'hard', '00000000-0000-0000-0000-00000000a004', now() - interval '60 days'),
        ('${ORG_A}', 'preco', 'hard', null, now() - interval '1 hour'),
        ('${ORG_B}', 'frete', 'hard', '00000000-0000-0000-0000-00000000b001', now() - interval '1 day');
      select skill_name || '|' || usos
        from public.fn_usos_de_skills_no_mes('${ORG_A}', now() - interval '30 days')
       order by 1;
      rollback;
    `)
      .trim()
      .split("\n")
      .filter((l) => l.includes("|"));
    expect(out).toEqual(["frete|2", "preco|1"]);
  });
});
