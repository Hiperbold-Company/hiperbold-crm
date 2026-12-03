import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * META DE RECEITA EM R$ + SÉRIE MENSAL (Leva 2, A2/A8, migration 1029).
 *
 *  1. `crm_metas` aceita `receita_ganha` com `alvo_cents` + moeda, e a constraint
 *     por indicador recusa o par errado (quantidade em receita, centavos em vendas);
 *  2. `vendas_ganhas` continua exigindo `alvo > 0` (a meta de antes não mudou);
 *  3. `fn_receita_ganha_mensal` devolve SEMPRE 12 meses, com zero onde não houve
 *     venda, soma só negócio GANHO, só na moeda da organização, no mês do fuso;
 *  4. a meta do mês vem junto, e some quando há recorte de funil/responsável;
 *  5. a função é INVOKER, fechada à anon e aberta à authenticated.
 *
 * Valores distintos de propósito, para nenhuma soma errada coincidir com uma certa.
 */

const ORG = "f2a90000-0000-4000-8000-000000000001";
const USER = "f2a90000-1111-4000-8000-000000000001";
const FUNIL_A = "f2a90000-4444-4000-8000-000000000001";
const FUNIL_B = "f2a90000-4444-4000-8000-000000000002";
const ETAPA_A = "f2a90000-5555-4000-8000-000000000001";
const ETAPA_B = "f2a90000-5555-4000-8000-000000000002";

type Linha = { mes: string; receita_cents: number; meta_cents: number | null; currency: string };

function serie(filtros: { funil?: string; tz?: string } = {}): Linha[] {
  const out = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${USER}"}', false);
    select coalesce(jsonb_agg(to_jsonb(r) order by r.mes), '[]'::jsonb)::text
      from public.fn_receita_ganha_mensal(
        '${ORG}'::uuid, '2026-12-01'::date, 12, '${filtros.tz ?? "UTC"}',
        ${filtros.funil ? `'${filtros.funil}'::uuid` : "null"}, null) r;
  `);
  return JSON.parse(lastLine(out)) as Linha[];
}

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
    insert into auth.users (id, email) values ('${USER}', 'leva2-receita@invariant.test')
      on conflict (id) do nothing;

    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'leva2-meta-receita', 'Leva2 Meta Receita', 'Leva2 Receita')
      on conflict (id) do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${USER}', '${ORG}', 'admin', now())
      on conflict do nothing;

    insert into public.crm_pipelines (id, organization_id, name, slug) values
      ('${FUNIL_A}', '${ORG}', 'Funil A', 'leva2r-a'),
      ('${FUNIL_B}', '${ORG}', 'Funil B', 'leva2r-b')
      on conflict (id) do nothing;
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values
      ('${ETAPA_A}', '${ORG}', '${FUNIL_A}', 'Novo', 'novo', 1000),
      ('${ETAPA_B}', '${ORG}', '${FUNIL_B}', 'Novo', 'novo', 1000)
      on conflict (id) do nothing;

    -- Janeiro: 10000 (funil A) + 2500 (funil B). Março: 7000 (A). Dezembro: 3300 (A).
    -- Fora da conta: um perdido de 99900 (com motivo: o gatilho exige), um ganho em USD de 88800 e um ganho de
    -- dezembro de 2025 (fora dos 12 meses).
    insert into public.crm_leads
      (id, organization_id, pipeline_id, stage_id, title, status, closed_at, value_cents, currency, lost_reason)
    values
      ('f2a90000-6666-4000-8000-000000000001', '${ORG}', '${FUNIL_A}', '${ETAPA_A}', 'jan A',     'won',  '2026-01-10 12:00Z', 10000, 'BRL', null),
      ('f2a90000-6666-4000-8000-000000000002', '${ORG}', '${FUNIL_B}', '${ETAPA_B}', 'jan B',     'won',  '2026-01-20 12:00Z',  2500, 'BRL', null),
      ('f2a90000-6666-4000-8000-000000000003', '${ORG}', '${FUNIL_A}', '${ETAPA_A}', 'mar A',     'won',  '2026-03-15 12:00Z',  7000, 'BRL', null),
      ('f2a90000-6666-4000-8000-000000000004', '${ORG}', '${FUNIL_A}', '${ETAPA_A}', 'dez A',     'won',  '2026-12-02 12:00Z',  3300, 'BRL', null),
      ('f2a90000-6666-4000-8000-000000000005', '${ORG}', '${FUNIL_A}', '${ETAPA_A}', 'perdido',   'lost', '2026-03-16 12:00Z', 99900, 'BRL', 'price'),
      ('f2a90000-6666-4000-8000-000000000006', '${ORG}', '${FUNIL_A}', '${ETAPA_A}', 'em dolar',  'won',  '2026-03-17 12:00Z', 88800, 'USD', null),
      ('f2a90000-6666-4000-8000-000000000007', '${ORG}', '${FUNIL_A}', '${ETAPA_A}', 'antigo',    'won',  '2025-12-31 12:00Z',  4400, 'BRL', null),
      -- 23h de 31/01 em UTC-3 já é 1º de fevereiro em UTC: o mês depende do fuso.
      ('f2a90000-6666-4000-8000-000000000008', '${ORG}', '${FUNIL_A}', '${ETAPA_A}', 'virada',    'won',  '2026-02-01 01:00Z',   600, 'BRL', null)
      on conflict (id) do nothing;

    insert into public.crm_metas (organization_id, periodo, indicador, alvo_cents, currency) values
      ('${ORG}', '2026-01-01', 'receita_ganha', 50000, 'BRL'),
      ('${ORG}', '2026-12-01', 'receita_ganha', 20000, 'BRL')
      on conflict do nothing;
  `);
});

describe("crm_metas — o par certo por indicador", () => {
  it("receita_ganha grava alvo_cents + moeda; a constraint recusa o par errado", () => {
    expect(
      tentar(`insert into public.crm_metas (organization_id, periodo, indicador, alvo_cents, currency)
              values ('${ORG}', '2026-05-01', 'receita_ganha', 1000, 'BRL');`),
    ).toBe(true);
    // quantidade em indicador de receita
    expect(
      tentar(`insert into public.crm_metas (organization_id, periodo, indicador, alvo)
              values ('${ORG}', '2026-06-01', 'receita_ganha', 10);`),
    ).toBe(false);
    // centavos em indicador de vendas
    expect(
      tentar(`insert into public.crm_metas (organization_id, periodo, indicador, alvo, alvo_cents)
              values ('${ORG}', '2026-07-01', 'vendas_ganhas', 10, 100);`),
    ).toBe(false);
    // receita sem valor positivo
    expect(
      tentar(`insert into public.crm_metas (organization_id, periodo, indicador, alvo_cents)
              values ('${ORG}', '2026-08-01', 'receita_ganha', 0);`),
    ).toBe(false);
    // moeda fora do formato ISO
    expect(
      tentar(`insert into public.crm_metas (organization_id, periodo, indicador, alvo_cents, currency)
              values ('${ORG}', '2026-09-01', 'receita_ganha', 1000, 'real');`),
    ).toBe(false);
  });

  it("vendas_ganhas segue exigindo a quantidade positiva", () => {
    expect(
      tentar(`insert into public.crm_metas (organization_id, periodo, indicador, alvo)
              values ('${ORG}', '2026-10-01', 'vendas_ganhas', 25);`),
    ).toBe(true);
    expect(
      tentar(`insert into public.crm_metas (organization_id, periodo, indicador, alvo)
              values ('${ORG}', '2026-11-01', 'vendas_ganhas', 0);`),
    ).toBe(false);
    expect(
      tentar(`insert into public.crm_metas (organization_id, periodo, indicador)
              values ('${ORG}', '2026-11-01', 'vendas_ganhas');`),
    ).toBe(false);
  });

  it("indicador desconhecido continua recusado", () => {
    expect(
      tentar(`insert into public.crm_metas (organization_id, periodo, indicador, alvo)
              values ('${ORG}', '2027-01-01', 'outra_coisa', 5);`),
    ).toBe(false);
  });
});

describe("fn_receita_ganha_mensal", () => {
  it("devolve 12 meses, de jan a dez de 2026, com zero onde não houve venda", () => {
    const s = serie();
    expect(s).toHaveLength(12);
    expect(s[0]?.mes).toBe("2026-01-01");
    expect(s[11]?.mes).toBe("2026-12-01");
    const porMes = Object.fromEntries(s.map((l) => [l.mes, l.receita_cents]));
    expect(porMes["2026-01-01"]).toBe(12500);
    expect(porMes["2026-02-01"]).toBe(600); // a venda da virada, em UTC
    expect(porMes["2026-03-01"]).toBe(7000); // o perdido e o USD ficam de fora
    expect(porMes["2026-12-01"]).toBe(3300);
    expect(s.filter((l) => l.receita_cents === 0)).toHaveLength(8);
    expect(new Set(s.map((l) => l.currency))).toEqual(new Set(["BRL"]));
  });

  it("o mês é o do fuso: a venda de 01h UTC de 1º/02 ainda é janeiro em São Paulo", () => {
    const porMes = Object.fromEntries(
      serie({ tz: "America/Sao_Paulo" }).map((l) => [l.mes, l.receita_cents]),
    );
    expect(porMes["2026-01-01"]).toBe(13100);
    expect(porMes["2026-02-01"]).toBe(0);
  });

  it("a meta do mês vem junto; mês sem meta fica nulo", () => {
    const s = serie();
    expect(s.find((l) => l.mes === "2026-01-01")?.meta_cents).toBe(50000);
    expect(s.find((l) => l.mes === "2026-12-01")?.meta_cents).toBe(20000);
    expect(s.find((l) => l.mes === "2026-03-01")?.meta_cents).toBeNull();
  });

  it("com recorte de funil segue o funil e a meta da empresa SAI", () => {
    const b = serie({ funil: FUNIL_B });
    expect(b).toHaveLength(12);
    expect(b.find((l) => l.mes === "2026-01-01")?.receita_cents).toBe(2500);
    expect(b.find((l) => l.mes === "2026-03-01")?.receita_cents).toBe(0);
    expect(b.every((l) => l.meta_cents === null)).toBe(true);
  });

  it("é SECURITY INVOKER, fechada à anon e aberta à authenticated", () => {
    expect(
      sql(`select p.prosecdef from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = 'fn_receita_ganha_mensal';`),
    ).toBe("f");
    const assinatura = "public.fn_receita_ganha_mensal(uuid,date,int,text,uuid,uuid)";
    expect(sql(`select has_function_privilege('anon', '${assinatura}', 'EXECUTE');`)).toBe("f");
    expect(sql(`select has_function_privilege('authenticated', '${assinatura}', 'EXECUTE');`)).toBe(
      "t",
    );
  });
});
