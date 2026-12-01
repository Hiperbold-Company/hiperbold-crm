/**
 * E32 (migration 1039) — `fn_cobranca_numeros_da_plataforma`: os três números do topo de
 * /admin/cobranca, da assinatura Hiperbold (billing_*). Só o Postgres prova que a agregação agrega:
 *
 *  - receita = recebidos (RECEIVED_IN_CASH, CONFIRMED, RECEIVED) menos estornos (REFUNDED), só com
 *    paid_at DENTRO da janela [início, fim); CHARGEBACK_REQUESTED e fora da janela não entram;
 *  - inadimplência = contratos `atrasada` AGORA, valor no preço do ciclo do contrato (mensal, anual);
 *  - cancelamentos = contratos distintos com evento de transição para `cancelada` na janela;
 *  - só service_role executa.
 *
 * Janela FIXA em 2031 (ninguém mais escreve ali) e inadimplência por DIFERENÇA, porque `atrasada`
 * é o estado de agora e outras suítes deixam contratos no mesmo banco.
 */
import { describe, expect, it } from "vitest";

import { sql } from "./psql-transporte";

const ORG = (n: number) => `1039a000-0000-4000-8000-00000000000${n}`;
const PLANO = "1039b000-0000-4000-8000-000000000001";
const DE = "2031-03-01T00:00:00Z";
const ATE = "2031-04-01T00:00:00Z";

interface Numeros {
  moeda: string;
  recebido_cents: number;
  estornado_cents: number;
  receita_cents: number;
  inadimplencia_qtd: number;
  inadimplencia_cents: number;
  cancelamentos_qtd: number;
}

function numeros(): Numeros {
  const out = sql(`select public.fn_cobranca_numeros_da_plataforma('${DE}'::timestamptz, '${ATE}'::timestamptz);`);
  return JSON.parse(out.trim().split("\n").at(-1)!);
}

let antes: Numeros;

describe("fn_cobranca_numeros_da_plataforma", () => {
  it("setup: plano com preço por ciclo, contratos em estados diferentes, pagamentos e eventos", () => {
    antes = numeros();
    sql(`
      ${[1, 2, 3, 4, 5].map((n) => `insert into public.organizations (id, slug, legal_name, display_name) values ('${ORG(n)}', 'i1039-${n}', 'i1039 LTDA', 'i1039') on conflict (id) do nothing;`).join("\n")}
      insert into public.billing_plans (id, code, version, name, price_monthly_cents, price_yearly_cents, limits)
        select '${PLANO}', 'i1039pl', 1, 'Plano 1039', 10000, 100000, limits from public.billing_plans where code = 'pro' order by version desc limit 1
        on conflict (id) do nothing;
      -- 1: atrasada mensal | 2: atrasada anual | 3: ativa | 4: cancelada | 5: cancelada (pelo conferidor)
      ${[
        [1, "atrasada", "monthly"],
        [2, "atrasada", "yearly"],
        [3, "ativa", "monthly"],
        [4, "cancelada", "monthly"],
        [5, "cancelada", "monthly"],
      ]
        .map(
          ([n, st, ci]) => `insert into public.billing_contracts (organization_id, plan_id, status, cycle) values ('${ORG(n as number)}', '${PLANO}', '${st}', '${ci}')
        on conflict (organization_id) do update set plan_id = excluded.plan_id, status = excluded.status, cycle = excluded.cycle;`,
        )
        .join("\n")}
    `);
    const pagar = (n: number, status: string, cents: number, quando: string, chave: string) =>
      `insert into public.billing_payments (organization_id, contract_id, gross_cents, status, paid_at, billing_period_start, billing_period_end, chave)
         select '${ORG(n)}', id, ${cents}, '${status}', '${quando}', '${quando}', '${quando}', '${chave}' from public.billing_contracts where organization_id = '${ORG(n)}'
         on conflict (organization_id, chave) do nothing;`;
    sql(`
      ${pagar(1, "RECEIVED_IN_CASH", 50000, "2031-03-10T12:00:00Z", "1039c000-0000-4000-8000-000000000001")}
      ${pagar(3, "CONFIRMED", 20000, "2031-03-15T12:00:00Z", "1039c000-0000-4000-8000-000000000002")}
      ${pagar(3, "RECEIVED", 10000, "2031-03-20T12:00:00Z", "1039c000-0000-4000-8000-000000000003")}
      ${pagar(3, "REFUNDED", 15000, "2031-03-25T12:00:00Z", "1039c000-0000-4000-8000-000000000004")}
      ${pagar(3, "CHARGEBACK_REQUESTED", 7777, "2031-03-12T12:00:00Z", "1039c000-0000-4000-8000-000000000005")}
      ${pagar(3, "RECEIVED", 99999, "2031-02-28T23:59:59Z", "1039c000-0000-4000-8000-000000000006")}
      ${pagar(3, "RECEIVED", 88888, "2031-04-01T00:00:00Z", "1039c000-0000-4000-8000-000000000007")}
    `);
    const evento = (n: number, tipo: string, de: string, para: string, quando: string) =>
      `insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, criado_em)
         select '${ORG(n)}', id, '${tipo}', '${de}', '${para}', 'teste1039', '${quando}' from public.billing_contracts where organization_id = '${ORG(n)}';`;
    sql(`
      delete from public.billing_contract_eventos where motivo = 'teste1039' and false;
      ${evento(4, "estado", "ativa", "cancelada", "2031-03-05T12:00:00Z")}
      ${evento(4, "estado", "ativa", "cancelada", "2031-03-06T12:00:00Z")}
      ${evento(5, "conferidor", "atrasada", "cancelada", "2031-03-20T12:00:00Z")}
      ${evento(1, "estado", "ativa", "atrasada", "2031-03-08T12:00:00Z")}
      ${evento(3, "estado", "ativa", "cancelada", "2031-04-02T12:00:00Z")}
      ${evento(3, "estado", "ativa", "cancelada", "2031-02-27T12:00:00Z")}
    `);
    expect(sql(`select count(*) from public.billing_contracts where organization_id::text like '1039a000%';`)).toBe("5");
  });

  it("receita: recebidos menos estornos, só dentro da janela, sem chargeback", () => {
    const n = numeros();
    expect(n.moeda).toBe("BRL");
    expect(n.recebido_cents - antes.recebido_cents).toBe(80000);
    expect(n.estornado_cents - antes.estornado_cents).toBe(15000);
    expect(n.receita_cents - antes.receita_cents).toBe(65000);
  });

  it("inadimplência: só contratos atrasados, no preço do ciclo de cada um", () => {
    const n = numeros();
    expect(n.inadimplencia_qtd - antes.inadimplencia_qtd).toBe(2);
    expect(n.inadimplencia_cents - antes.inadimplencia_cents).toBe(10000 + 100000);
  });

  it("cancelamentos: contratos distintos com saída para cancelada na janela", () => {
    const n = numeros();
    expect(n.cancelamentos_qtd - antes.cancelamentos_qtd).toBe(2);
  });

  it("janela vazia não conta nada da fixture", () => {
    const out = sql(`select public.fn_cobranca_numeros_da_plataforma('2032-01-01T00:00:00Z'::timestamptz, '2032-02-01T00:00:00Z'::timestamptz);`);
    const n = JSON.parse(out.trim().split("\n").at(-1)!) as Numeros;
    expect(n.receita_cents).toBe(0);
    expect(n.cancelamentos_qtd).toBe(0);
  });

  it("só o service_role executa (nem public, nem anon, nem authenticated)", () => {
    const pode = (papel: string) =>
      sql(`select has_function_privilege('${papel}', 'public.fn_cobranca_numeros_da_plataforma(timestamptz, timestamptz)', 'execute');`);
    expect(pode("service_role")).toBe("t");
    expect(pode("anon")).toBe("f");
    expect(pode("authenticated")).toBe("f");
  });

  it("é security definer com pg_temp no search_path", () => {
    expect(
      sql(`select prosecdef || '|' || (select bool_or(c like '%pg_temp%') from unnest(proconfig) c) from pg_proc where proname = 'fn_cobranca_numeros_da_plataforma';`),
    ).toBe("true|true");
  });
});
