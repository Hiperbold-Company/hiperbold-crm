import { spawn } from "node:child_process";

import { beforeAll, describe, expect, it } from "vitest";

import { countAs, lastLine, sql } from "./gov-helpers";

/**
 * ENRIQUECIMENTO DE CONTATOS (migration 1150), contra o Postgres do `pnpm test:db`
 * (baseline aplicado):
 *
 *   1. cada atendente lê o enriquecimento da PRÓPRIA organização, e nada da outra;
 *   2. `authenticated` não escreve na tabela (só SELECT), nem na própria organização;
 *      `anon` não lê;
 *   3. um vigente por contato (unique) e o CHECK da fonte;
 *   4. anonimizar o contato apaga o enriquecimento dele e só o dele;
 *   5. a gravação (`fn_contact_enrichment_gravar`) é condicional ao contato e disputa a MESMA
 *      trava da anonimização: nem antes, nem durante, nem depois dela um enriquecimento sobrevive
 *      no titular anonimizado; a tentativa sem resultado arma o intervalo sem apagar dado bom.
 */

const ORG_A = "1150aaaa-0000-4000-8000-000000000001";
const ORG_B = "1150bbbb-0000-4000-8000-000000000002";
const USER_A = "1150aaaa-1111-4000-8000-000000000001";
const USER_B = "1150bbbb-1111-4000-8000-000000000002";
const CT_A = "1150aaaa-3333-4000-8000-000000000001";
const CT_B = "1150bbbb-3333-4000-8000-000000000002";
const CT_A2 = "1150aaaa-3333-4000-8000-000000000003";

function semear(org: string, user: string, ct: string, tag: string): string {
  return `
    insert into auth.users (id, email) values ('${user}', 'enr-${tag}@invariant.test') on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${org}', 'enr-inv-${tag}', 'Enriquecimento Inv ${tag}', 'ENR ${tag}') on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at)
      values ('${user}', '${org}', 'agent', now()) on conflict do nothing;
    insert into public.contacts (id, organization_id, display_name)
      values ('${ct}', '${org}', 'Contato Enr ${tag}') on conflict (id) do nothing;
    insert into public.contact_enrichments (organization_id, contact_id, fonte, dados, custo_tokens)
      values ('${org}', '${ct}', 'site', '{"name":"Empresa ${tag}"}', 10)
      on conflict (organization_id, contact_id) do nothing;
  `;
}

function recusa(script: string): string {
  try {
    sql(script);
    return "";
  } catch (err) {
    return String((err as { stderr?: string }).stderr ?? err);
  }
}

beforeAll(() => {
  sql(
    semear(ORG_A, USER_A, CT_A, "a") +
      semear(ORG_B, USER_B, CT_B, "b") +
      `insert into public.contacts (id, organization_id, display_name)
         values ('${CT_A2}', '${ORG_A}', 'Vizinho Enr') on conflict (id) do nothing;
       insert into public.contact_enrichments (organization_id, contact_id, fonte, dados)
         values ('${ORG_A}', '${CT_A2}', 'busca', '{"name":"Vizinha"}')
         on conflict (organization_id, contact_id) do nothing;`,
  );
});

describe("RLS de contact_enrichments entre duas organizações", () => {
  it("controle positivo: cada atendente lê o da própria organização", () => {
    expect(countAs(USER_A, `select count(*) from public.contact_enrichments where contact_id = '${CT_A}';`)).toBe(1);
    expect(countAs(USER_B, `select count(*) from public.contact_enrichments where contact_id = '${CT_B}';`)).toBe(1);
  });

  it("atendente de A não lê nada de B, e o de B nada de A", () => {
    expect(countAs(USER_A, `select count(*) from public.contact_enrichments where organization_id = '${ORG_B}';`)).toBe(0);
    expect(countAs(USER_B, `select count(*) from public.contact_enrichments where organization_id = '${ORG_A}';`)).toBe(0);
  });
});

describe("privilégio do tamanho do uso", () => {
  const comoAtendente = (dml: string) => `
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${USER_A}"}', false);
    ${dml};
  `;

  it("authenticated não insere, não altera e não apaga nem na própria organização", () => {
    expect(
      recusa(comoAtendente(`insert into public.contact_enrichments (organization_id, contact_id, fonte) values ('${ORG_A}', '${CT_A2}', 'site')`)),
    ).toMatch(/permission denied/);
    expect(recusa(comoAtendente(`update public.contact_enrichments set custo_tokens = 0 where contact_id = '${CT_A}'`))).toMatch(
      /permission denied/,
    );
    expect(recusa(comoAtendente(`delete from public.contact_enrichments where contact_id = '${CT_A}'`))).toMatch(/permission denied/);
  });

  it("anon não lê", () => {
    expect(recusa(`set role anon; select count(*) from public.contact_enrichments;`)).toMatch(/permission denied/);
  });

  it("service_role tem só o que usa", () => {
    expect(
      lastLine(
        sql(`select coalesce(string_agg(privilege_type, ',' order by privilege_type), '')
               from information_schema.role_table_grants
              where table_schema = 'public' and table_name = 'contact_enrichments' and grantee = 'service_role';`),
      ),
    ).toBe("DELETE,INSERT,SELECT,UPDATE");
  });
});

describe("forma da tabela", () => {
  it("um vigente por contato", () => {
    expect(
      recusa(`insert into public.contact_enrichments (organization_id, contact_id, fonte) values ('${ORG_A}', '${CT_A}', 'site');`),
    ).toMatch(/contact_enrichments_um_por_contato/);
  });

  it("fonte fora do vocabulário é recusada", () => {
    expect(
      recusa(`begin; delete from public.contact_enrichments where contact_id = '${CT_A}';
              insert into public.contact_enrichments (organization_id, contact_id, fonte) values ('${ORG_A}', '${CT_A}', 'chute'); rollback;`),
    ).toMatch(/contact_enrichments_fonte_check/);
  });
});

describe("anonimizar o contato apaga o enriquecimento (LGPD)", () => {
  beforeAll(() => {
    sql(`select public.fn_lgpd_cascade_redact_contact('${ORG_A}', '${CT_A}', null);`);
  });

  it("o do titular some", () => {
    expect(lastLine(sql(`select count(*) from public.contact_enrichments where contact_id = '${CT_A}';`))).toBe("0");
  });

  it("CONTROLE: o do vizinho e o da outra organização ficam", () => {
    expect(lastLine(sql(`select count(*) from public.contact_enrichments where contact_id in ('${CT_A2}', '${CT_B}');`))).toBe("2");
  });

  it("a contagem entra no registro da cascata", () => {
    expect(
      lastLine(
        sql(`select metadata->'cascaded_to'->>'contact_enrichments' from public.api_audit_log
              where action = 'lgpd.redact_executed' and resource_id = '${CT_A}' order by created_at desc limit 1;`),
      ),
    ).toBe("1");
  });
});

const CONTAINER = process.env.TEST_DB_CONTAINER;
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sessão psql assíncrona, em paralelo com a do teste (mesmo padrão das invariantes de trava). */
function psqlAssincrono(script: string): Promise<{ saida: string; ms: number }> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const p = spawn(
      "docker",
      ["exec", "-i", CONTAINER as string, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let saida = "";
    let erro = "";
    p.stdout.on("data", (d: Buffer) => (saida += d.toString()));
    p.stderr.on("data", (d: Buffer) => (erro += d.toString()));
    p.on("close", (codigo) => {
      if (codigo === 0) resolve({ saida: saida.trim(), ms: Date.now() - t0 });
      else reject(new Error(`psql falhou (${codigo}): ${erro}`));
    });
    p.stdin.end(script);
  });
}

const CT_G1 = "1150aaaa-3333-4000-8000-000000000011";
const CT_G2 = "1150aaaa-3333-4000-8000-000000000012";
const CT_G3 = "1150aaaa-3333-4000-8000-000000000013";
const CT_G4 = "1150aaaa-3333-4000-8000-000000000014";
const CT_G5 = "1150aaaa-3333-4000-8000-000000000015";

const gravar = (ct: string, fonte: string, dados = "{}") =>
  `select public.fn_contact_enrichment_gravar('${ORG_A}', '${ct}', '${fonte}', '${dados}'::jsonb, 5, null)`;

describe("gravação condicional (fn_contact_enrichment_gravar)", () => {
  beforeAll(() => {
    sql(
      [CT_G1, CT_G2, CT_G3, CT_G4, CT_G5]
        .map(
          (ct, i) => `insert into public.contacts (id, organization_id, display_name)
                        values ('${ct}', '${ORG_A}', 'Contato Gravar ${i}') on conflict (id) do nothing;`,
        )
        .join("\n"),
    );
  });

  it("grava e devolve o carimbo; a tentativa sem resultado depois NÃO apaga o dado bom, só carimba", () => {
    expect(lastLine(sql(`${gravar(CT_G1, "site", '{"name":"Boa"}')} is not null;`))).toBe("t");
    sql(`update public.contact_enrichments set tentativa_em = now() - interval '9 days', coletado_em = now() - interval '9 days'
          where contact_id = '${CT_G1}';`);
    expect(lastLine(sql(`${gravar(CT_G1, "nenhum")} is not null;`))).toBe("t");
    expect(
      lastLine(
        sql(`select fonte || '|' || (dados->>'name') || '|' || (coletado_em < now() - interval '8 days')::text
                    || '|' || (tentativa_em > now() - interval '1 minute')::text
               from public.contact_enrichments where contact_id = '${CT_G1}';`),
      ),
    ).toBe("site|Boa|true|true");
  });

  it("sem linha, a tentativa sem resultado cria a linha `nenhum` (arma o intervalo)", () => {
    sql(`${gravar(CT_G2, "nenhum")};`);
    expect(
      lastLine(sql(`select fonte || '|' || dados::text || '|' || (tentativa_em is not null)::text
                      from public.contact_enrichments where contact_id = '${CT_G2}';`)),
    ).toBe("nenhum|{}|true");
  });

  it("contato anonimizado: recusa (null), sem linha — vale para dado e para tentativa", () => {
    // Anonimiza pelo caminho real (a constraint `contacts_anonymized_locked` recusa o UPDATE solto).
    sql(`select public.fn_lgpd_cascade_redact_contact('${ORG_A}', '${CT_G3}', null);`);
    expect(lastLine(sql(`${gravar(CT_G3, "site", '{"name":"X"}')} is null;`))).toBe("t");
    expect(lastLine(sql(`${gravar(CT_G3, "nenhum")} is null;`))).toBe("t");
    expect(lastLine(sql(`select count(*) from public.contact_enrichments where contact_id = '${CT_G3}';`))).toBe("0");
  });

  it("contato de OUTRA organização: recusa", () => {
    expect(
      lastLine(sql(`select public.fn_contact_enrichment_gravar('${ORG_B}', '${CT_G4}', 'site', '{}'::jsonb, 0, null) is null;`)),
    ).toBe("t");
  });

  it("anonimização em andamento: a gravação ESPERA a trava e então recusa", async () => {
    const anonimizando = psqlAssincrono(
      `begin;\nselect public.fn_lgpd_cascade_redact_contact('${ORG_A}', '${CT_G4}', null);\nselect pg_sleep(2);\ncommit;`,
    );
    await dormir(600);
    const gravando = await psqlAssincrono(`${gravar(CT_G4, "site", '{"name":"Tarde"}')} is null;`);
    await anonimizando;
    expect(gravando.saida.split("\n").pop()).toBe("t");
    expect(gravando.ms).toBeGreaterThan(800);
    expect(lastLine(sql(`select count(*) from public.contact_enrichments where contact_id = '${CT_G4}';`))).toBe("0");
  });

  it("gravação em andamento: a anonimização espera e apaga o que ela gravou", async () => {
    const gravando = psqlAssincrono(`begin;\n${gravar(CT_G5, "site", '{"name":"Antes"}')};\nselect pg_sleep(2);\ncommit;`);
    await dormir(600);
    await psqlAssincrono(`select public.fn_lgpd_cascade_redact_contact('${ORG_A}', '${CT_G5}', null);`);
    await gravando;
    expect(lastLine(sql(`select count(*) from public.contact_enrichments where contact_id = '${CT_G5}';`))).toBe("0");
  });

  it("authenticated e anon não executam a função", () => {
    expect(
      lastLine(
        sql(`select has_function_privilege('authenticated', 'public.fn_contact_enrichment_gravar(uuid, uuid, text, jsonb, integer, text)', 'execute')::text
                 || '|' || has_function_privilege('anon', 'public.fn_contact_enrichment_gravar(uuid, uuid, text, jsonb, integer, text)', 'execute')::text
                 || '|' || has_function_privilege('service_role', 'public.fn_contact_enrichment_gravar(uuid, uuid, text, jsonb, integer, text)', 'execute')::text;`),
      ),
    ).toBe("false|false|true");
  });
});
