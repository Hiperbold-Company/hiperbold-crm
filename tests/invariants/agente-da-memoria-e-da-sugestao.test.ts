import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Migration 1035: `org_memory_entries.agent_id` e `lead_state.next_action_agent_id`, as colunas que
 * alimentam o "Agente" de Memória e Sugestões da IA. Provadas no catálogo do Postgres do baseline:
 * existem, são anuláveis, apontam para `ai_agents` e apagar o agente SOLTA a linha (`on delete set null`,
 * confdeltype 'n') em vez de apagar o aprendizado ou a sugestão.
 */
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 2,
});
afterAll(() => pool.end());

const CASOS = [
  { tabela: "org_memory_entries", coluna: "agent_id" },
  { tabela: "lead_state", coluna: "next_action_agent_id" },
];

describe.each(CASOS)("$tabela.$coluna", ({ tabela, coluna }) => {
  it("existe, é uuid e aceita nulo", async () => {
    const { rows } = await pool.query(
      `select data_type, is_nullable from information_schema.columns
        where table_schema = 'public' and table_name = $1 and column_name = $2`,
      [tabela, coluna],
    );
    expect(rows).toEqual([{ data_type: "uuid", is_nullable: "YES" }]);
  });

  it("referencia ai_agents com on delete set null", async () => {
    const { rows } = await pool.query(
      `select c.confdeltype, rc.relname as alvo
         from pg_constraint c
         join pg_class t on t.oid = c.conrelid
         join pg_namespace n on n.oid = t.relnamespace and n.nspname = 'public'
         join pg_class rc on rc.oid = c.confrelid
         join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
        where c.contype = 'f' and t.relname = $1 and a.attname = $2`,
      [tabela, coluna],
    );
    expect(rows).toEqual([{ confdeltype: "n", alvo: "ai_agents" }]);
  });
});
