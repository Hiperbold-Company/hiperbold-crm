import { beforeAll, describe, expect, it } from "vitest";

import { countAs, lastLine, sql, writeCountAs } from "./gov-helpers";

/**
 * META POR VENDEDOR (migration 1052, porte do repositório oficial).
 *
 *  1. empresa e vendedor convivem no mesmo mês e indicador; UMA meta por dono,
 *     mês e indicador (o segundo insert do mesmo dono falha), e a da empresa
 *     segue única;
 *  2. dono e funil na mesma linha são recusados (meta por funil de vendedor não existe);
 *  3. isolamento entre 2 organizações: o membro de B não vê nada de A;
 *  4. visibilidade: o vendedor vê a dele e a da empresa, o colega atendente não
 *     vê a dele, o gerente vê todas; atendente não grava;
 *  5. escrita: o manager, pela sessão e SEM a Server Action, só grava meta para vendedor
 *     membro ativo e não viewer da PRÓPRIA organização (outra organização, revogado e
 *     leitor são recusados no insert e no update);
 *  6. fn_receita_ganha_mensal continua com UMA linha por mês e a meta da empresa,
 *     mesmo com meta de receita de vendedor no mês.
 */

const ORG_A = "f3b00000-0000-4000-8000-00000000000a";
const ORG_B = "f3b00000-0000-4000-8000-00000000000b";
const GERENTE = "f3b00000-1111-4000-8000-000000000001";
const ANA = "f3b00000-1111-4000-8000-000000000002";
const BETO = "f3b00000-1111-4000-8000-000000000003";
const DE_B = "f3b00000-1111-4000-8000-000000000004";
const REVOGADO = "f3b00000-1111-4000-8000-000000000005";
const LEITOR = "f3b00000-1111-4000-8000-000000000006";
const FUNIL = "f3b00000-4444-4000-8000-000000000001";

function tentar(comando: string): boolean {
  try {
    sql(comando);
    return true;
  } catch {
    return false;
  }
}

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${GERENTE}', 'mv-gerente@invariant.test'),
      ('${ANA}', 'mv-ana@invariant.test'),
      ('${BETO}', 'mv-beto@invariant.test'),
      ('${DE_B}', 'mv-b@invariant.test'),
      ('${REVOGADO}', 'mv-revogado@invariant.test'),
      ('${LEITOR}', 'mv-leitor@invariant.test')
      on conflict (id) do nothing;

    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'mv-org-a', 'MV Org A', 'MV A'),
      ('${ORG_B}', 'mv-org-b', 'MV Org B', 'MV B')
      on conflict (id) do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at, revoked_at) values
      ('${GERENTE}', '${ORG_A}', 'manager', now(), null),
      ('${ANA}', '${ORG_A}', 'agent', now(), null),
      ('${BETO}', '${ORG_A}', 'agent', now(), null),
      ('${DE_B}', '${ORG_B}', 'admin', now(), null),
      ('${REVOGADO}', '${ORG_A}', 'agent', now(), now()),
      ('${LEITOR}', '${ORG_A}', 'viewer', now(), null)
      on conflict do nothing;

    insert into public.crm_pipelines (id, organization_id, name, slug) values
      ('${FUNIL}', '${ORG_A}', 'Funil MV', 'mv-funil')
      on conflict (id) do nothing;

    insert into public.crm_metas (organization_id, periodo, indicador, alvo, vendedor_id) values
      ('${ORG_A}', '2026-12-01', 'vendas_ganhas', 40, null),
      ('${ORG_A}', '2026-12-01', 'vendas_ganhas', 8, '${ANA}'),
      ('${ORG_B}', '2026-12-01', 'vendas_ganhas', 99, '${DE_B}');
    insert into public.crm_metas (organization_id, periodo, indicador, alvo_cents, currency, vendedor_id) values
      ('${ORG_A}', '2026-12-01', 'receita_ganha', 50000, 'BRL', null),
      ('${ORG_A}', '2026-12-01', 'receita_ganha', 7000, 'BRL', '${ANA}');
  `);
});

describe("crm_metas — dono, unicidade e funil", () => {
  it("empresa e vendedor convivem no mesmo mês e indicador", () => {
    expect(
      sql(`select count(*) from public.crm_metas
            where organization_id = '${ORG_A}' and periodo = '2026-12-01' and indicador = 'vendas_ganhas';`),
    ).toBe("2");
  });

  it("uma meta por vendedor, mês e indicador", () => {
    expect(
      tentar(`insert into public.crm_metas (organization_id, periodo, indicador, alvo, vendedor_id)
              values ('${ORG_A}', '2026-12-01', 'vendas_ganhas', 3, '${ANA}');`),
    ).toBe(false);
    // Outro vendedor no mesmo mês é outra meta.
    expect(
      tentar(`insert into public.crm_metas (organization_id, periodo, indicador, alvo, vendedor_id)
              values ('${ORG_A}', '2026-11-01', 'vendas_ganhas', 3, '${BETO}');`),
    ).toBe(true);
  });

  it("a meta da empresa continua única por mês e indicador", () => {
    expect(
      tentar(`insert into public.crm_metas (organization_id, periodo, indicador, alvo)
              values ('${ORG_A}', '2026-12-01', 'vendas_ganhas', 41);`),
    ).toBe(false);
  });

  it("dono e funil na mesma linha são recusados", () => {
    expect(
      tentar(`insert into public.crm_metas (organization_id, periodo, indicador, alvo, vendedor_id, pipeline_id)
              values ('${ORG_A}', '2027-01-01', 'vendas_ganhas', 3, '${ANA}', '${FUNIL}');`),
    ).toBe(false);
  });

  it("vendedor_id é FK para auth.users (id inexistente recusado)", () => {
    expect(
      tentar(`insert into public.crm_metas (organization_id, periodo, indicador, alvo, vendedor_id)
              values ('${ORG_A}', '2027-02-01', 'vendas_ganhas', 3, 'f3b00000-9999-4000-8000-000000000999');`),
    ).toBe(false);
  });
});

describe("crm_metas — isolamento e visibilidade", () => {
  const total = (org: string) => `select count(*) from public.crm_metas where organization_id = '${org}';`;
  const doVendedor = (id: string) =>
    `select count(*) from public.crm_metas where organization_id = '${ORG_A}' and vendedor_id = '${id}';`;

  it("o membro da outra organização não vê nada de A, e A não vê a de B", () => {
    expect(countAs(DE_B, total(ORG_A))).toBe(0);
    expect(countAs(GERENTE, total(ORG_B))).toBe(0);
    expect(countAs(ANA, total(ORG_B))).toBe(0);
  });

  it("o vendedor vê a própria meta e as da empresa", () => {
    expect(countAs(ANA, doVendedor(ANA))).toBe(2);
    expect(
      countAs(ANA, `select count(*) from public.crm_metas where organization_id = '${ORG_A}' and vendedor_id is null;`),
    ).toBe(2);
  });

  it("o colega atendente não vê a meta de outro vendedor", () => {
    expect(countAs(BETO, doVendedor(ANA))).toBe(0);
    expect(
      countAs(BETO, `select count(*) from public.crm_metas where organization_id = '${ORG_A}' and vendedor_id is null;`),
    ).toBe(2);
  });

  it("o gerente vê a meta de todo vendedor", () => {
    expect(countAs(GERENTE, doVendedor(ANA))).toBe(2);
  });

  it("atendente não grava meta (nem a própria)", () => {
    expect(
      writeCountAs(
        ANA,
        `insert into public.crm_metas (organization_id, periodo, indicador, alvo, vendedor_id)
         values ('${ORG_A}', '2027-03-01', 'vendas_ganhas', 99, '${ANA}')`,
      ),
    ).toBe(0);
  });
});

describe("crm_metas — o dono da meta é validado pelo banco (REST direta)", () => {
  const inserir = (mes: string, vendedor: string) =>
    `insert into public.crm_metas (organization_id, periodo, indicador, alvo, vendedor_id)
     values ('${ORG_A}', '${mes}', 'vendas_ganhas', 5, '${vendedor}')`;

  it("recusa vendedor de outra organização, revogado e viewer", () => {
    expect(writeCountAs(GERENTE, inserir("2027-04-01", DE_B))).toBe(0);
    expect(writeCountAs(GERENTE, inserir("2027-04-01", REVOGADO))).toBe(0);
    expect(writeCountAs(GERENTE, inserir("2027-04-01", LEITOR))).toBe(0);
  });

  it("aceita vendedor membro ativo da organização", () => {
    expect(writeCountAs(GERENTE, inserir("2027-04-01", BETO))).toBe(1);
  });

  it("o update não troca o dono para quem não pode ser dono", () => {
    for (const invalido of [DE_B, REVOGADO, LEITOR]) {
      expect(
        writeCountAs(
          GERENTE,
          `update public.crm_metas set vendedor_id = '${invalido}'
            where organization_id = '${ORG_A}' and periodo = '2027-04-01' and vendedor_id = '${BETO}'`,
        ),
      ).toBe(0);
    }
  });
});

describe("fn_receita_ganha_mensal com meta de vendedor no mês", () => {
  it("uma linha por mês e a meta da EMPRESA (não a do vendedor)", () => {
    const out = sql(`
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${GERENTE}"}', false);
      select coalesce(jsonb_agg(to_jsonb(r) order by r.mes), '[]'::jsonb)::text
        from public.fn_receita_ganha_mensal('${ORG_A}'::uuid, '2026-12-01'::date, 12, 'UTC', null, null) r;
    `);
    const linhas = JSON.parse(lastLine(out)) as Array<{ mes: string; meta_cents: number | null }>;
    expect(linhas).toHaveLength(12);
    expect(linhas.find((l) => l.mes === "2026-12-01")?.meta_cents).toBe(50000);
  });
});
