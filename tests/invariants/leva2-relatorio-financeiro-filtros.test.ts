import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * RELATÓRIO FINANCEIRO — filtro por funil e por responsável do negócio
 * (Leva 2, item A8, migration 1028).
 *
 * `fn_relatorio_financeiro` ganhou `p_pipeline` e `p_owner`. A comanda se liga ao
 * negócio por `crm_lead_links` (`target_kind = 'order'`), e o lançamento do caixa
 * chega ao negócio pela comanda (`financial_entries.sale_id`). O que se prova:
 *
 *  1. SEM filtro, o resultado é o de sempre (inclusive chamando com 3 argumentos);
 *  2. COM funil, só entra comanda ligada a negócio daquele funil, e só os
 *     lançamentos dessa comanda;
 *  3. COM responsável, o mesmo, pelo `owner_user_id` do negócio;
 *  4. lançamento AVULSO (sem comanda) e comanda sem negócio somem com qualquer
 *     filtro;
 *  5. os dois filtros juntos se cruzam (E, não OU);
 *  6. a função segue INVOKER e fechada à anon.
 *
 * Valores distintos de propósito, para nenhuma soma errada coincidir com uma certa.
 */

const ORG = "f2a80000-0000-4000-8000-000000000001";
const USER_1 = "f2a80000-1111-4000-8000-000000000001";
const USER_2 = "f2a80000-1111-4000-8000-000000000002";
const CONTA = "f2a80000-2222-4000-8000-000000000001";
const PIX = "f2a80000-3333-4000-8000-000000000001";
const FUNIL_A = "f2a80000-4444-4000-8000-000000000001";
const FUNIL_B = "f2a80000-4444-4000-8000-000000000002";
const ETAPA_A = "f2a80000-5555-4000-8000-000000000001";
const ETAPA_B = "f2a80000-5555-4000-8000-000000000002";
const LEAD_A = "f2a80000-6666-4000-8000-000000000001"; // funil A, responsável 1
const LEAD_B = "f2a80000-6666-4000-8000-000000000002"; // funil B, responsável 2
const VENDA_A = "f2a80000-7777-4000-8000-000000000001"; // 10000, ligada ao lead A
const VENDA_B = "f2a80000-7777-4000-8000-000000000002"; //  5000, ligada ao lead B
const VENDA_SOLTA = "f2a80000-7777-4000-8000-000000000003"; // 2000, sem negócio

const JANEIRO = ["2026-01-01", "2026-01-31"] as const;

type Relatorio = {
  entradas_cents: number;
  saidas_cents: number;
  saldo_cents: number;
  comandas_finalizadas: number;
  faturado_cents: number;
  por_moeda?: Record<string, { faturado_cents: number; entradas_cents: number }>;
};

function relatorio(
  filtros: { funil?: string; dono?: string } | "tres-argumentos" = {},
): Relatorio {
  const [de, ate] = JANEIRO;
  const chamada =
    filtros === "tres-argumentos"
      ? `public.fn_relatorio_financeiro('${ORG}'::uuid, '${de}'::date, '${ate}'::date)`
      : `public.fn_relatorio_financeiro('${ORG}'::uuid, '${de}'::date, '${ate}'::date,
           ${filtros.funil ? `'${filtros.funil}'::uuid` : "null"},
           ${filtros.dono ? `'${filtros.dono}'::uuid` : "null"})`;
  const out = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${USER_1}"}', false);
    select ${chamada}::text;
  `);
  return JSON.parse(lastLine(out)) as Relatorio;
}

beforeAll(() => {
  // O módulo financeiro INSTALADO antes de semear: `sales` nasce na provisionadora.
  sql("select public.fn_financeiro_provisionar();");
  sql(`
    insert into auth.users (id, email) values
      ('${USER_1}', 'leva2-fin-1@invariant.test'),
      ('${USER_2}', 'leva2-fin-2@invariant.test')
      on conflict (id) do nothing;

    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'leva2-fin-filtros', 'Leva2 Financeiro Filtros', 'Leva2 Fin')
      on conflict (id) do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${USER_1}', '${ORG}', 'admin', now()),
      ('${USER_2}', '${ORG}', 'agent', now())
      on conflict do nothing;

    insert into public.financial_accounts (id, organization_id, name) values
      ('${CONTA}', '${ORG}', 'Caixa leva2')
      on conflict (id) do nothing;

    insert into public.payment_methods (id, organization_id, name) values
      ('${PIX}', '${ORG}', 'Pix')
      on conflict (id) do nothing;

    insert into public.crm_pipelines (id, organization_id, name, slug) values
      ('${FUNIL_A}', '${ORG}', 'Funil A', 'leva2-a'),
      ('${FUNIL_B}', '${ORG}', 'Funil B', 'leva2-b')
      on conflict (id) do nothing;
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values
      ('${ETAPA_A}', '${ORG}', '${FUNIL_A}', 'Novo', 'novo', 1000),
      ('${ETAPA_B}', '${ORG}', '${FUNIL_B}', 'Novo', 'novo', 1000)
      on conflict (id) do nothing;
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, owner_user_id) values
      ('${LEAD_A}', '${ORG}', '${FUNIL_A}', '${ETAPA_A}', 'Negócio A', '${USER_1}'),
      ('${LEAD_B}', '${ORG}', '${FUNIL_B}', '${ETAPA_B}', 'Negócio B', '${USER_2}')
      on conflict (id) do nothing;

    insert into public.sales
      (id, organization_id, number, payment_method_id, status,
       total_cents, currency, finalized_at) values
      ('${VENDA_A}',     '${ORG}', 1, '${PIX}', 'finalized', 10000, 'BRL', '2026-01-10 12:00Z'),
      ('${VENDA_B}',     '${ORG}', 2, '${PIX}', 'finalized',  5000, 'BRL', '2026-01-11 12:00Z'),
      ('${VENDA_SOLTA}', '${ORG}', 3, '${PIX}', 'finalized',  2000, 'BRL', '2026-01-12 12:00Z')
      on conflict (id) do nothing;

    insert into public.crm_lead_links
      (organization_id, lead_id, target_kind, target_id, link_kind) values
      ('${ORG}', '${LEAD_A}', 'order', '${VENDA_A}', 'comanda_do_ganho'),
      ('${ORG}', '${LEAD_B}', 'order', '${VENDA_B}', 'comanda_do_ganho')
      on conflict do nothing;

    -- Entradas das comandas (sale_id) + um lançamento avulso de cada direção
    -- (sale_id nulo), que não pertence a funil nem a responsável nenhum.
    insert into public.financial_entries
      (id, organization_id, account_id, sale_id, direction, amount_cents, currency,
       entry_date, status, paid_at, origin) values
      ('f2a80000-8888-4000-8000-000000000001', '${ORG}', '${CONTA}', '${VENDA_A}',     'in', 10000, 'BRL', '2026-01-10', 'paid', now(), 'sale'),
      ('f2a80000-8888-4000-8000-000000000002', '${ORG}', '${CONTA}', '${VENDA_B}',     'in',  5000, 'BRL', '2026-01-11', 'paid', now(), 'sale'),
      ('f2a80000-8888-4000-8000-000000000003', '${ORG}', '${CONTA}', '${VENDA_SOLTA}', 'in',  2000, 'BRL', '2026-01-12', 'paid', now(), 'sale'),
      ('f2a80000-8888-4000-8000-000000000004', '${ORG}', '${CONTA}', null,             'in',   700, 'BRL', '2026-01-13', 'paid', now(), 'manual'),
      ('f2a80000-8888-4000-8000-000000000005', '${ORG}', '${CONTA}', null,             'out',  300, 'BRL', '2026-01-14', 'paid', now(), 'manual')
      on conflict (id) do nothing;
  `);
});

describe("relatório financeiro — a função com filtros", () => {
  it("continua SECURITY INVOKER e fechada à anon, na assinatura nova", () => {
    expect(
      sql(`select p.prosecdef from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = 'fn_relatorio_financeiro';`),
    ).toBe("f");
    const assinatura = "public.fn_relatorio_financeiro(uuid,date,date,uuid,uuid)";
    expect(sql(`select has_function_privilege('anon', '${assinatura}', 'EXECUTE');`)).toBe("f");
    expect(sql(`select has_function_privilege('authenticated', '${assinatura}', 'EXECUTE');`)).toBe(
      "t",
    );
  });

  it("só existe UMA assinatura (a de 3 argumentos saiu, senão a chamada da REST fica ambígua)", () => {
    expect(
      sql(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = 'fn_relatorio_financeiro';`),
    ).toBe("1");
  });
});

describe("relatório financeiro — sem filtro é o total de antes", () => {
  it("com os dois filtros nulos soma tudo, inclusive comanda solta e lançamento avulso", () => {
    const r = relatorio();
    expect(r).toMatchObject({
      comandas_finalizadas: 3,
      faturado_cents: 17000,
      entradas_cents: 17700,
      saidas_cents: 300,
      saldo_cents: 17400,
    });
  });

  it("chamar com 3 argumentos dá exatamente o mesmo resultado", () => {
    expect(relatorio("tres-argumentos")).toEqual(relatorio());
  });
});

describe("relatório financeiro — com filtro só entra o que está ligado a negócio", () => {
  it("por funil: só a comanda do funil e o lançamento dela; o avulso e a comanda solta somem", () => {
    const a = relatorio({ funil: FUNIL_A });
    expect(a).toMatchObject({
      comandas_finalizadas: 1,
      faturado_cents: 10000,
      entradas_cents: 10000,
      saidas_cents: 0,
      saldo_cents: 10000,
    });
    expect(a.por_moeda?.BRL).toMatchObject({ faturado_cents: 10000, entradas_cents: 10000 });

    expect(relatorio({ funil: FUNIL_B })).toMatchObject({
      comandas_finalizadas: 1,
      faturado_cents: 5000,
      entradas_cents: 5000,
    });
  });

  it("por responsável do negócio", () => {
    expect(relatorio({ dono: USER_1 })).toMatchObject({
      comandas_finalizadas: 1,
      faturado_cents: 10000,
      entradas_cents: 10000,
    });
    expect(relatorio({ dono: USER_2 })).toMatchObject({
      comandas_finalizadas: 1,
      faturado_cents: 5000,
      entradas_cents: 5000,
    });
  });

  it("funil e responsável se cruzam: E, não OU", () => {
    expect(relatorio({ funil: FUNIL_A, dono: USER_1 })).toMatchObject({
      faturado_cents: 10000,
    });
    expect(relatorio({ funil: FUNIL_A, dono: USER_2 })).toMatchObject({
      comandas_finalizadas: 0,
      faturado_cents: 0,
      entradas_cents: 0,
      saidas_cents: 0,
    });
  });

  it("lançamento avulso nunca entra com filtro: a saída de 300 e a entrada de 700 somem", () => {
    for (const filtro of [{ funil: FUNIL_A }, { funil: FUNIL_B }, { dono: USER_1 }, { dono: USER_2 }]) {
      const r = relatorio(filtro);
      expect(r.saidas_cents).toBe(0);
      expect(r.entradas_cents).toBe(r.faturado_cents); // só as entradas das comandas do recorte
    }
  });

  it("funil sem nenhum negócio ligado devolve zero, e não o total", () => {
    expect(relatorio({ funil: "f2a80000-4444-4000-8000-0000000000ff" })).toMatchObject({
      comandas_finalizadas: 0,
      faturado_cents: 0,
      entradas_cents: 0,
    });
  });
});


describe("lançamentos do recorte (a lista da tela bate com os cartões)", () => {
  function lancamentos(
    funil: string | null,
    dono: string | null,
  ): Array<{ amount_cents: string; sale_id: string | null }> {
    const out = sql(`
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${USER_1}"}', false);
      select coalesce(json_agg(r), '[]')::text
        from public.fn_lancamentos_do_recorte('${ORG}'::uuid, '2026-01-01'::date, '2026-01-31'::date, null,
             ${funil ? `'${funil}'::uuid` : "null"}, ${dono ? `'${dono}'::uuid` : "null"}) r;
    `);
    return JSON.parse(lastLine(out));
  }

  it("com funil só vêm os lançamentos da comanda do funil; o avulso some", () => {
    const l = lancamentos(FUNIL_A, null);
    expect(l.map((x) => Number(x.amount_cents))).toEqual([10000]);
    expect(l[0]?.sale_id).toBe(VENDA_A);
  });

  it("com responsável, o mesmo; funil e responsável em conflito dão lista vazia", () => {
    expect(lancamentos(null, USER_2).map((x) => Number(x.amount_cents))).toEqual([5000]);
    expect(lancamentos(FUNIL_A, USER_2)).toEqual([]);
  });

  it("a soma da lista é a entrada do relatório no mesmo recorte", () => {
    const soma = lancamentos(FUNIL_B, null).reduce((a, x) => a + Number(x.amount_cents), 0);
    expect(soma).toBe(relatorio({ funil: FUNIL_B }).entradas_cents);
  });
});
