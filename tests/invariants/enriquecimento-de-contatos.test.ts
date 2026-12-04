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
 *   4. anonimizar o contato apaga o enriquecimento dele e só o dele.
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
