/**
 * Migration 1270: as chaves que a exclusão de uma empresa percorre têm índice. Sem ele, cada contato apagado
 * varria `crm_lead_activities` inteira e a exclusão passava do limite de tempo da API.
 */
import { describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const CHAVES: Array<[tabela: string, coluna: string]> = [
  ["crm_lead_activities", "contact_id"],
  ["crm_lead_activities", "actor_agent_id"],
  ["crm_leads", "contact_id"],
  ["contacts", "is_merged_into"],
  ["contacts", "person_id"],
  ["messages", "demanda_id"],
  ["webhook_events_log", "channel_session_id"],
];

describe("migration 1270: a exclusão de uma empresa tem índice nas chaves do caminho", () => {
  it.each(CHAVES)("%s.%s: a consulta da chave usa índice", (tabela, coluna) => {
    // A coluna tem de ser mesmo uma chave estrangeira: senão o caso mede o nada.
    const ehChave = lastLine(
      sql(`select count(*) from pg_constraint c
             join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
            where c.contype = 'f' and c.conrelid = 'public.${tabela}'::regclass and a.attname = '${coluna}';`),
    );
    expect(Number(ehChave)).toBeGreaterThan(0);

    const plano = sql(`
      begin;
      set local enable_seqscan = off;
      set local plan_cache_mode = force_generic_plan;
      prepare consulta(uuid) as select 1 from only public.${tabela} x where $1 = ${coluna} for key share of x;
      explain (costs off) execute consulta(null);
      rollback;`);
    expect(plano).toMatch(/Index|Bitmap/);
    expect(plano).not.toMatch(/Seq Scan/);
  });

  it("fn_exclusao_executar tem prazo próprio e conserva o search_path", () => {
    const config = lastLine(
      sql(`select array_to_string(proconfig, ';') from pg_proc
            where oid = 'public.fn_exclusao_executar(uuid, uuid, boolean)'::regprocedure;`),
    );
    expect(config).toContain("statement_timeout=120s");
    expect(config).toContain("search_path=public, pg_temp");
  });
});
