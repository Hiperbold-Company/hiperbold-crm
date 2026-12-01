import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * `fn_ultima_chamada_por_ferramenta` (migration 1042): a última chamada de cada
 * ferramenta MCP, agregada no banco. Mede o que o banco instalado faz: as duas
 * formas de `tool_calls`, o filtro por organização, a janela, o dry-run e quem
 * pode executar.
 */
const ORG_A = "00000000-0000-0000-0000-0000000010a1";
const ORG_B = "00000000-0000-0000-0000-0000000010b1";

describe("fn_ultima_chamada_por_ferramenta", () => {
  it("só service_role executa; anon, authenticated e public não", () => {
    const out = sql(`
      select
        has_function_privilege('anon', 'public.fn_ultima_chamada_por_ferramenta(uuid, timestamptz)', 'execute'),
        has_function_privilege('authenticated', 'public.fn_ultima_chamada_por_ferramenta(uuid, timestamptz)', 'execute'),
        has_function_privilege('service_role', 'public.fn_ultima_chamada_por_ferramenta(uuid, timestamptz)', 'execute');
    `).trim();
    expect(out).toBe("f|f|t");
  });

  it("é security definer com search_path fixo", () => {
    const out = sql(`
      select prosecdef, array_to_string(proconfig, ',')
        from pg_proc where proname = 'fn_ultima_chamada_por_ferramenta';
    `).trim();
    expect(out).toBe("t|search_path=public, pg_temp");
  });

  it("agrega por ferramenta nas duas formas, isola a organização e ignora teste e janela", () => {
    const out = sql(`
      begin;
      set local session_replication_role = replica;  -- sem FKs: só o que a função lê
      insert into public.ai_agent_runs
        (organization_id, agent_id, agent_version_id, is_dry_run, started_at, tool_calls)
      values
        ('${ORG_A}', gen_random_uuid(), gen_random_uuid(), false, now() - interval '10 days',
          '[{"step":0,"tool_calls":[{"tool_name":"mcp_estq__buscar"},{"tool_name":"enviar_mensagem"}]}]'),
        ('${ORG_A}', gen_random_uuid(), gen_random_uuid(), false, now() - interval '2 days',
          '[{"step":0,"tool_calls":[{"tool_name":"mcp_estq__buscar"}]}]'),
        ('${ORG_A}', gen_random_uuid(), gen_random_uuid(), false, now() - interval '3 days',
          '[{"tool_name":"mcp_estq__listar"}]'),
        ('${ORG_A}', gen_random_uuid(), gen_random_uuid(), true, now() - interval '1 hour',
          '[{"step":0,"tool_calls":[{"tool_name":"mcp_estq__buscar"}]}]'),
        ('${ORG_A}', gen_random_uuid(), gen_random_uuid(), false, now() - interval '200 days',
          '[{"step":0,"tool_calls":[{"tool_name":"mcp_velha__x"}]}]'),
        ('${ORG_B}', gen_random_uuid(), gen_random_uuid(), false, now() - interval '1 day',
          '[{"step":0,"tool_calls":[{"tool_name":"mcp_alheia__y"}]}]');
      select tool_name || '|' || (round(extract(epoch from now() - ultima) / 86400))::int
        from public.fn_ultima_chamada_por_ferramenta('${ORG_A}', now() - interval '90 days')
       order by 1;
      rollback;
    `)
      .trim()
      .split("\n")
      .filter((l) => l.includes("|"));
    expect(out).toEqual(["mcp_estq__buscar|2", "mcp_estq__listar|3"]);
  });
});
