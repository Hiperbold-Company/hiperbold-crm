/**
 * Migration 1037 (Leva 2): três contagens da Leva 1 passam a agregar no banco.
 *
 *  - `fn_conversas_no_mes_por_agente`: conversas DISTINTAS por agente (execução real, com conversa,
 *    a partir de p_desde), sem teto de linhas;
 *  - `fn_resumo_webhooks_por_entrada`: chamadas na janela e a chamada MAIS RECENTE de cada entrada;
 *  - `fn_jev_uso_no_mes`: decisões / comparadas / concordaram por tarefa.
 *
 * Provado no Postgres real, com DUAS organizações: a contagem de uma nunca enxerga a outra. As FKs
 * são dispensadas (`session_replication_role = replica`) porque o que se mede é a agregação, não a
 * cadeia de cadastro; os UUIDs fixos não colidem com os de outros invariantes.
 *
 * Roda via `pnpm test:db tests/invariants/leva2-rpcs-de-contagem.test.ts`.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./psql-transporte";

const ORG_A = "10370000-0000-4000-8000-00000000000a";
const ORG_B = "10370000-0000-4000-8000-00000000000b";
const AG1 = "10370001-0000-4000-8000-000000000001";
const AG2 = "10370001-0000-4000-8000-000000000002";
const AG_B = "10370001-0000-4000-8000-0000000000b1";
const FONTE1 = "10370002-0000-4000-8000-000000000001";
const FONTE2 = "10370002-0000-4000-8000-000000000002";
const FONTE3 = "10370002-0000-4000-8000-000000000003";
const FONTE_B = "10370002-0000-4000-8000-0000000000b1";
const VAZIO = "10370009-0000-4000-8000-000000000000";

const conv = (n: number) => `10370003-0000-4000-8000-${String(n).padStart(12, "0")}`;
const DESDE = "2026-12-01 03:00:00+00";

/** Roda um script com as FKs dispensadas só nesta sessão. */
function sem_fk(script: string): string {
  return sql(`set session_replication_role = replica;\n${script}`);
}

function run(org: string, agente: string, conversa: string | null, quando: string, dry = false): string {
  const c = conversa ? `'${conversa}'` : "null";
  return `insert into public.ai_agent_runs (organization_id, agent_id, agent_version_id, conversation_id, started_at, is_dry_run)
    values ('${org}', '${agente}', gen_random_uuid(), ${c}, '${quando}', ${dry});`;
}

function captura(org: string, fonte: string, outcome: string, motivo: string | null, quando: string): string {
  const m = motivo ? `'${motivo}'` : "null";
  return `insert into public.webhook_lead_captures (organization_id, webhook_source_id, source_name, outcome, reject_reason, received_at)
    values ('${org}', '${fonte}', 'fonte', '${outcome}', ${m}, '${quando}');`;
}

function obs(org: string, tarefa: string, n: number, concordou: boolean | null, quando: string): string {
  // `concordou` é coluna gerada de rotulo_jev x rotulo_atual: null = falta um dos lados.
  const jev = concordou === null ? "null" : "'a'";
  const atual = concordou === null ? "null" : concordou ? "'a'" : "'b'";
  return `insert into public.jev_observacoes (organization_id, tarefa, estado, rotulo_jev, rotulo_atual, created_at)
    select '${org}', '${tarefa}', 'decidindo', ${jev}, ${atual}, '${quando}' from generate_series(1, ${n});`;
}

beforeAll(() => {
  sem_fk(`
    -- AG1: 2 execuções na MESMA conversa + 1 em outra = 2 distintas; 1 dry run, 1 sem conversa e 1 do mês
    -- passado ficam de fora. AG2: nenhuma execução válida. Org B tem a sua, com conversa própria.
    ${run(ORG_A, AG1, conv(1), "2026-12-02 10:00:00+00")}
    ${run(ORG_A, AG1, conv(1), "2026-12-03 10:00:00+00")}
    ${run(ORG_A, AG1, conv(2), "2026-12-04 10:00:00+00")}
    ${run(ORG_A, AG1, conv(3), "2026-12-04 10:00:00+00", true)}
    ${run(ORG_A, AG1, null, "2026-12-04 10:00:00+00")}
    ${run(ORG_A, AG1, conv(4), "2026-11-30 12:00:00+00")}
    ${run(ORG_A, AG2, conv(5), "2026-12-05 10:00:00+00", true)}
    ${run(ORG_B, AG_B, conv(6), "2026-12-05 10:00:00+00")}
    ${run(ORG_B, AG1, conv(7), "2026-12-05 10:00:00+00")}
    -- Além de 1000 execuções (o teto do PostgREST): 1500 execuções em 1200 conversas, no AG2.
    insert into public.ai_agent_runs (organization_id, agent_id, agent_version_id, conversation_id, started_at)
      select '${ORG_A}', '${AG2}', gen_random_uuid(),
             ('10370004-0000-4000-8000-' || lpad(((g % 1200) + 1)::text, 12, '0'))::uuid, '2026-12-06 10:00:00+00'
        from generate_series(1, 1500) g;

    -- Webhooks. FONTE1: 3 chamadas, a mais recente recusada. FONTE2: recusa antiga, depois sucesso.
    -- FONTE3: só uma chamada fora da janela. Org B: chamadas na própria fonte e na FONTE1 (outra org).
    ${captura(ORG_A, FONTE1, "criado", null, "2026-11-25 10:00:00+00")}
    ${captura(ORG_A, FONTE1, "criado", null, "2026-11-28 10:00:00+00")}
    ${captura(ORG_A, FONTE1, "recusado", "assinatura_invalida", "2026-11-30 10:00:00+00")}
    ${captura(ORG_A, FONTE2, "recusado", "corpo_invalido", "2026-11-20 10:00:00+00")}
    ${captura(ORG_A, FONTE2, "duplicado", null, "2026-11-29 10:00:00+00")}
    ${captura(ORG_A, FONTE3, "recusado", "corpo_invalido", "2026-09-01 10:00:00+00")}
    ${captura(ORG_B, FONTE_B, "recusado", "corpo_invalido", "2026-11-30 10:00:00+00")}
    ${captura(ORG_B, FONTE1, "recusado", "corpo_invalido", "2026-11-30 11:00:00+00")}

    -- Jev. manipulacao: 3 decisões, 2 comparadas, 1 concordância; humano: 2500 (além de 1000);
    -- o mês passado e a outra organização não entram.
    ${obs(ORG_A, "manipulacao", 1, null, "2026-12-10 12:00:00+00")}
    ${obs(ORG_A, "manipulacao", 1, true, "2026-12-10 12:00:00+00")}
    ${obs(ORG_A, "manipulacao", 1, false, "2026-12-10 12:00:00+00")}
    ${obs(ORG_A, "manipulacao", 1, true, "2026-11-30 12:00:00+00")}
    ${obs(ORG_A, "humano", 2500, true, "2026-12-11 12:00:00+00")}
    ${obs(ORG_B, "manipulacao", 4, true, "2026-12-10 12:00:00+00")}
  `);
});

describe("1037: fn_conversas_no_mes_por_agente", () => {
  const consulta = (org: string) =>
    sql(`select agent_id || '=' || conversas from public.fn_conversas_no_mes_por_agente('${org}', '${DESDE}') order by agent_id;`)
      .split("\n")
      .filter(Boolean);

  it("conta conversas DISTINTAS; dry run, sem conversa e mês passado ficam de fora; passa de 1000 execuções", () => {
    // AG1: conv 1 (duas execuções) + conv 2 = 2. AG2: só as 1500 execuções válidas = 1200 distintas.
    expect(consulta(ORG_A)).toEqual([`${AG1}=2`, `${AG2}=1200`]);
  });

  it("a outra organização só enxerga as próprias execuções (mesmo agente de outra org não vaza)", () => {
    expect(consulta(ORG_B)).toEqual([`${AG1}=1`, `${AG_B}=1`]);
  });

  it("organização sem execuções devolve vazio", () => {
    expect(consulta(VAZIO)).toEqual([]);
  });

  it("é definer SÓ para service_role: nem anon nem authenticated executam", () => {
    const f = "public.fn_conversas_no_mes_por_agente(uuid, timestamptz)";
    expect(sql(`select prosecdef from pg_proc where oid = '${f}'::regprocedure;`)).toBe("t");
    expect(sql(`select array_to_string(proconfig, ',') from pg_proc where oid = '${f}'::regprocedure;`)).toContain("pg_temp");
    for (const papel of ["anon", "authenticated"]) {
      expect(sql(`select has_function_privilege('${papel}', '${f}', 'execute');`)).toBe("f");
    }
    expect(sql(`select has_function_privilege('service_role', '${f}', 'execute');`)).toBe("t");
  });
});

describe("1037: fn_resumo_webhooks_por_entrada", () => {
  const consulta = (org: string, ids: string[]) =>
    sql(`
      select webhook_source_id || '|' || chamadas || '|' || ultimo_outcome || '|' || coalesce(ultimo_motivo, '-')
        from public.fn_resumo_webhooks_por_entrada('${org}', '2026-11-01 12:00:00+00',
             array[${ids.map((i) => `'${i}'::uuid`).join(",")}]) order by webhook_source_id;
    `)
      .split("\n")
      .filter(Boolean);

  it("conta a janela e devolve a chamada mais recente de cada entrada", () => {
    expect(consulta(ORG_A, [FONTE1, FONTE2, FONTE3])).toEqual([
      `${FONTE1}|3|recusado|assinatura_invalida`, // a mais recente foi recusada
      `${FONTE2}|2|duplicado|-`, // recusou antes, depois deu certo: a última manda
    ]); // FONTE3 só tem chamada fora da janela: nem aparece (o TypeScript preenche 0)
  });

  it("não vaza chamada de outra organização, nem para a mesma fonte pedida", () => {
    // A fonte FONTE1 tem uma chamada recusada da org B mais recente que a da org A: não conta na A.
    expect(consulta(ORG_B, [FONTE1, FONTE_B])).toEqual([
      `${FONTE1}|1|recusado|corpo_invalido`,
      `${FONTE_B}|1|recusado|corpo_invalido`,
    ]);
    expect(consulta(ORG_A, [FONTE_B])).toEqual([]);
  });

  it("é invoker e fechada para anon", () => {
    const f = "public.fn_resumo_webhooks_por_entrada(uuid, timestamptz, uuid[])";
    expect(sql(`select prosecdef from pg_proc where oid = '${f}'::regprocedure;`)).toBe("f");
    expect(sql(`select has_function_privilege('anon', '${f}', 'execute');`)).toBe("f");
    expect(sql(`select has_function_privilege('authenticated', '${f}', 'execute');`)).toBe("t");
  });
});

describe("1037: fn_jev_uso_no_mes", () => {
  const consulta = (org: string) =>
    sql(`select tarefa || '|' || decisoes || '|' || comparadas || '|' || concordaram
           from public.fn_jev_uso_no_mes('${org}', '${DESDE}') order by tarefa;`)
      .split("\n")
      .filter(Boolean);

  it("agrupa por tarefa só no mês e só da organização, e conta além de 1000 linhas", () => {
    expect(consulta(ORG_A)).toEqual(["humano|2500|2500|2500", "manipulacao|3|2|1"]);
  });

  it("a outra organização enxerga só as próprias decisões", () => {
    expect(consulta(ORG_B)).toEqual(["manipulacao|4|4|4"]);
    expect(consulta(VAZIO)).toEqual([]);
  });

  it("é invoker e fechada para anon", () => {
    const f = "public.fn_jev_uso_no_mes(uuid, timestamptz)";
    expect(sql(`select prosecdef from pg_proc where oid = '${f}'::regprocedure;`)).toBe("f");
    expect(sql(`select has_function_privilege('anon', '${f}', 'execute');`)).toBe("f");
    expect(sql(`select has_function_privilege('authenticated', '${f}', 'execute');`)).toBe("t");
  });
});
