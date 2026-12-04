/**
 * 1130 (D-253): planos da Hiperbold pela Stripe para empresas dos EUA.
 *
 * Mede no banco que o baseline instala:
 * - `billing_stripe_clientes` e `billing_stripe_eventos` são deny-all (mesmo
 *   desenho de `billing_customers`), e as funções novas não são alcançáveis por
 *   `anon`/`authenticated`;
 * - `fn_billing_stripe_aplicar_evento` alimenta o MESMO `billing_contracts` do
 *   Asaas (ativa, renova, atraso pelo conferidor, cancelar no fim), é
 *   idempotente pelo event id e confere a organização do metadata contra o
 *   customer gravado (isolamento entre duas organizações);
 * - contrato com assinatura da Stripe viva não pode ser apagado.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

const ORG_A = "a1130000-0000-4000-8000-0000000000a1";
const ORG_B = "a1130000-0000-4000-8000-0000000000b2";
const ORG_ASAAS = "a1130000-0000-4000-8000-0000000000c3";
const ORG_ATRASO = "a1130000-0000-4000-8000-0000000000d4";
const ORG_LIVE = "a1130000-0000-4000-8000-0000000000e5";
const ORG_MORTA = "a1130000-0000-4000-8000-0000000000f6";
const ORG_BR_STRIPE = "a1130000-0000-4000-8000-0000000000a7";

function erroDe(script: string): string | null {
  try {
    sql(script);
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

function prepararOrg(org: string, customer: string, extra = ""): void {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name, country)
    values ('${org}', 'i1130-${org.slice(-2)}', 'i1130 LLC', 'i1130', 'US') on conflict (id) do nothing;
    insert into public.billing_contracts (organization_id, plan_id, status, current_period_end)
    values ('${org}', (select id from public.billing_plans where code = 'pro' and active limit 1), 'avaliacao', now() + interval '3 days')
    on conflict (organization_id) do update set status = 'avaliacao', current_period_end = now() + interval '3 days',
      stripe_subscription_id = null, stripe_assinatura_encerrada_em = null, cancel_at_period_end = false ${extra};
    select public.fn_billing_stripe_vincular_cliente('${org}', 'teste', '${customer}', null);
  `);
}

function plano(): string {
  return sql(`select id from public.billing_plans where code = 'pro' and active limit 1;`);
}

/** Modo `teste`: o evento leva `livemode: false` salvo quando o caso diz outra coisa. */
function aplicar(eventId: string, tipo: string, dados: Record<string, unknown>): Record<string, unknown> {
  const json = JSON.stringify({ livemode: false, ...dados }).replace(/'/g, "''");
  return JSON.parse(sql(`select public.fn_billing_stripe_aplicar_evento('${eventId}', '${tipo}', 'teste', '${json}'::jsonb);`));
}

function epoch(expr: string): number {
  return Number(sql(`select extract(epoch from ${expr})::bigint;`));
}

function dadosPagos(org: string, customer: string, sub: string, invoice: string): Record<string, unknown> {
  return {
    organization_id: org,
    customer,
    subscription: sub,
    cancel_at_period_end: false,
    periodo_inicio: epoch("now() - interval '1 hour'"),
    periodo_fim: epoch("now() + interval '30 days'"),
    plan_id: plano(),
    ciclo: "monthly",
    invoice_id: invoice,
    valor_cents: 4900,
    moeda: "USD",
  };
}

beforeAll(() => {
  prepararOrg(ORG_A, "cus_i1130a");
  prepararOrg(ORG_B, "cus_i1130b");
  prepararOrg(ORG_ASAAS, "cus_i1130c", ", asaas_subscription_id = 'sub_asaasi1130', asaas_assinatura_encerrada_em = null");
  prepararOrg(ORG_ATRASO, "cus_i1130d");
  prepararOrg(ORG_LIVE, "cus_i1130e");
  prepararOrg(ORG_MORTA, "cus_i1130f");
  prepararOrg(ORG_BR_STRIPE, "cus_i1130g");
});

describe.each(["billing_stripe_clientes", "billing_stripe_eventos"])("1130: `%s` é deny-all", (tabela) => {
  it("RLS ligada e nenhuma policy", () => {
    expect(sql(`select relrowsecurity from pg_class where oid = 'public.${tabela}'::regclass;`)).toBe("t");
    expect(sql(`select count(*) from pg_policies where schemaname = 'public' and tablename = '${tabela}';`)).toBe("0");
  });

  it("anon e authenticated barrados por permission denied; service_role lê e não escreve", () => {
    for (const papel of ["anon", "authenticated"]) {
      expect(erroDe(`set role ${papel}; select * from public.${tabela}; reset role;`)).toContain("permission denied");
    }
    const privs = sql(`
      select coalesce(string_agg(distinct privilege_type, ',' order by privilege_type), 'NENHUM')
        from information_schema.role_table_grants
       where table_schema = 'public' and table_name = '${tabela}' and grantee = 'service_role';`);
    // Mesma régua de planos-asaas.test.ts: SELECT e nenhuma escrita (REFERENCES/TRIGGER vêm do default ACL e não escrevem).
    expect(privs).toContain("SELECT");
    for (const escrita of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) expect(privs).not.toContain(escrita);
  });
});

describe("1130: as funções novas não são alcançáveis pela anon key nem por sessão de usuário", () => {
  it.each([
    "fn_billing_stripe_aplicar_evento(text, text, text, jsonb)",
    "fn_billing_stripe_vincular_cliente(uuid, text, text, uuid)",
  ])("%s", (assinatura) => {
    for (const papel of ["anon", "authenticated"]) {
      expect(sql(`select has_function_privilege('${papel}', 'public.${assinatura}', 'execute');`)).toBe("f");
    }
    expect(sql(`select has_function_privilege('service_role', 'public.${assinatura}', 'execute');`)).toBe("t");
  });
});

describe("1130: fn_billing_stripe_aplicar_evento no mesmo modelo de assinatura", () => {
  it("invoice.paid ativa: pagamento em USD, gateway stripe, fim exclusivo 00:00 de São Paulo do dia seguinte", () => {
    const dados = dadosPagos(ORG_A, "cus_i1130a", "sub_i1130a", "in_i1130a1");
    const r = aplicar("evt_i1130a1", "invoice.paid", dados);
    expect(r.resultado).toBe("aplicado");
    expect(r.organization_id).toBe(ORG_A);

    const c = sql(`
      select status || '|' || gateway || '|' || stripe_subscription_id || '|' ||
             (current_period_end = (((to_timestamp(${dados.periodo_fim}) at time zone 'America/Sao_Paulo')::date + 1)::timestamp at time zone 'America/Sao_Paulo'))
        from public.billing_contracts where organization_id = '${ORG_A}';`);
    expect(c).toBe("ativa|stripe|sub_i1130a|true");
    expect(
      sql(`select currency || '|' || gross_cents || '|' || origem from public.billing_payments where stripe_invoice_id = 'in_i1130a1';`),
    ).toBe("USD|4900|stripe");
  });

  it("o mesmo evento de novo não tem efeito (idempotente pelo event id)", () => {
    const r = aplicar("evt_i1130a1", "invoice.paid", dadosPagos(ORG_A, "cus_i1130a", "sub_i1130a", "in_i1130a1"));
    expect(r.resultado).toBe("repetido");
    expect(sql(`select count(*) from public.billing_payments where stripe_invoice_id = 'in_i1130a1';`)).toBe("1");
  });

  it("isolamento: metadata com a organização B e o customer da A não toca em B", () => {
    const antes = sql(`select status || coalesce(gateway, '-') from public.billing_contracts where organization_id = '${ORG_B}';`);
    const r = aplicar("evt_i1130b1", "invoice.paid", dadosPagos(ORG_B, "cus_i1130a", "sub_i1130x", "in_i1130b1"));
    expect(r.resultado).toBe("sem_vinculo");
    expect(sql(`select status || coalesce(gateway, '-') from public.billing_contracts where organization_id = '${ORG_B}';`)).toBe(antes);
    expect(sql(`select count(*) from public.billing_payments where stripe_invoice_id = 'in_i1130b1';`)).toBe("0");
    expect(sql(`select resultado || '|' || coalesce(organization_id::text, 'nulo') from public.billing_stripe_eventos where event_id = 'evt_i1130b1';`)).toBe(
      "sem_vinculo|nulo",
    );
  });

  it("assinatura do Asaas viva no contrato: divergente, nada muda", () => {
    const r = aplicar("evt_i1130c1", "invoice.paid", dadosPagos(ORG_ASAAS, "cus_i1130c", "sub_i1130c", "in_i1130c1"));
    expect(r.resultado).toBe("divergente");
    expect(sql(`select coalesce(gateway, '-') from public.billing_contracts where organization_id = '${ORG_ASAAS}';`)).not.toBe("stripe");
  });

  it("subscription.updated liga cancelar no fim; com a assinatura viva o contrato não pode ser apagado", () => {
    const base = dadosPagos(ORG_A, "cus_i1130a", "sub_i1130a", "in_x");
    const r = aplicar("evt_i1130a2", "customer.subscription.updated", { ...base, cancel_at_period_end: true });
    expect(r.resultado).toBe("aplicado");
    expect(sql(`select cancel_at_period_end from public.billing_contracts where organization_id = '${ORG_A}';`)).toBe("t");
    expect(erroDe(`delete from public.billing_contracts where organization_id = '${ORG_A}';`)).toContain("billing_cancele_na_stripe_antes");
  });

  it("subscription.deleted grava o encerramento; o conferidor cancela no fim do período", () => {
    const r = aplicar("evt_i1130a3", "customer.subscription.deleted", dadosPagos(ORG_A, "cus_i1130a", "sub_i1130a", "in_x"));
    expect(r.resultado).toBe("aplicado");
    expect(
      sql(`select cancel_at_period_end || '|' || (stripe_assinatura_encerrada_em is not null) from public.billing_contracts where organization_id = '${ORG_A}';`),
    ).toBe("true|true");
  });

  it("invoice.payment_failed com o período pago já vencido: atrasada, pelo conferidor", () => {
    sql(`update public.billing_contracts set status = 'ativa', current_period_end = now() - interval '1 hour', gateway = 'stripe', stripe_subscription_id = 'sub_i1130d' where organization_id = '${ORG_ATRASO}';`);
    const r = aplicar("evt_i1130d1", "invoice.payment_failed", {
      organization_id: ORG_ATRASO,
      customer: "cus_i1130d",
      subscription: "sub_i1130d",
    });
    expect(r.resultado).toBe("aplicado");
    expect(sql(`select status from public.billing_contracts where organization_id = '${ORG_ATRASO}';`)).toBe("atrasada");
  });
});

describe("1130: livemode do evento x modo da chave (achado 3)", () => {
  it.each([
    ["evento de produção (livemode true) com chave de teste", { livemode: true }],
    ["evento sem livemode", { livemode: null }],
  ])("%s: recibo ignorado com motivo livemode_divergente, nada aplicado", (_rotulo, extra) => {
    const id = extra.livemode === null ? "evt_i1130e2" : "evt_i1130e1";
    const inv = extra.livemode === null ? "in_i1130e2" : "in_i1130e1";
    const r = aplicar(id, "invoice.paid", { ...dadosPagos(ORG_LIVE, "cus_i1130e", "sub_i1130e", inv), ...extra });
    expect(r.resultado).toBe("ignorado");
    expect(r.motivo).toBe("livemode_divergente");
    expect(sql(`select count(*) from public.billing_payments where stripe_invoice_id = '${inv}';`)).toBe("0");
    expect(sql(`select status || '|' || coalesce(gateway, '-') from public.billing_contracts where organization_id = '${ORG_LIVE}';`)).toBe("avaliacao|-");
    expect(sql(`select resultado || '|' || motivo || '|' || coalesce(organization_id::text, 'nulo') from public.billing_stripe_eventos where event_id = '${id}';`)).toBe(
      "ignorado|livemode_divergente|nulo",
    );
  });

  it("evento de teste com modo produção também é ignorado", () => {
    const json = JSON.stringify({ ...dadosPagos(ORG_LIVE, "cus_i1130e", "sub_i1130e", "in_i1130e3"), livemode: false });
    const r = JSON.parse(sql(`select public.fn_billing_stripe_aplicar_evento('evt_i1130e3', 'invoice.paid', 'producao', '${json}'::jsonb);`));
    expect(r.resultado).toBe("ignorado");
    expect(r.motivo).toBe("livemode_divergente");
  });
});

describe("1130: invoice.paid de assinatura encerrada na Stripe (achado 5)", () => {
  it.each(["canceled", "incomplete_expired"])("status %s: não concede período nem limpa o encerramento; recibo ignorado com motivo", (status) => {
    const enc = "2026-11-01 00:00:00+00";
    sql(`update public.billing_contracts set stripe_subscription_id = 'sub_i1130f', stripe_assinatura_encerrada_em = '${enc}' where organization_id = '${ORG_MORTA}';`);
    const antes = sql(`select current_period_end::text || '|' || status from public.billing_contracts where organization_id = '${ORG_MORTA}';`);
    const id = `evt_i1130f${status === "canceled" ? "1" : "2"}`;
    const inv = `in_i1130f${status === "canceled" ? "1" : "2"}`;
    const r = aplicar(id, "invoice.paid", { ...dadosPagos(ORG_MORTA, "cus_i1130f", "sub_i1130f", inv), status_assinatura: status });
    expect(r.resultado).toBe("ignorado");
    expect(r.motivo).toBe("assinatura_encerrada_na_stripe");
    expect(sql(`select current_period_end::text || '|' || status from public.billing_contracts where organization_id = '${ORG_MORTA}';`)).toBe(antes);
    expect(sql(`select stripe_assinatura_encerrada_em is not null from public.billing_contracts where organization_id = '${ORG_MORTA}';`)).toBe("t");
    expect(sql(`select count(*) from public.billing_payments where stripe_invoice_id = '${inv}';`)).toBe("0");
    expect(sql(`select resultado || '|' || motivo from public.billing_stripe_eventos where event_id = '${id}';`)).toBe("ignorado|assinatura_encerrada_na_stripe");
  });
});

describe("1130: pedido de assinatura pelo Asaas de quem é da Stripe (achado 1c)", () => {
  /** Insere (e desfaz) um pedido de assinatura; devolve o erro, ou "" quando o banco aceitou. */
  function inserirPedido(org: string): string {
    return (
      erroDe(`
      begin;
      insert into public.billing_orders (organization_id, ambiente, tipo, metodo, amount_cents, plan_id, ciclo)
      values ('${org}', 'sandbox', 'assinatura', 'CREDIT_CARD', 4900, (select id from public.billing_plans where code = 'pro' and active limit 1), 'monthly');
      rollback;`) ?? ""
    );
  }

  it("assinatura da Stripe viva com país BR: o banco recusa (billing_assinatura_pela_stripe)", () => {
    sql(`update public.organizations set country = 'BR' where id = '${ORG_BR_STRIPE}';
         update public.billing_contracts set stripe_subscription_id = 'sub_i1130g', stripe_assinatura_encerrada_em = null where organization_id = '${ORG_BR_STRIPE}';`);
    expect(inserirPedido(ORG_BR_STRIPE)).toContain("billing_assinatura_pela_stripe");
  });

  it("país US sem assinatura viva: recusado; com a Stripe encerrada e país BR: aceito", () => {
    expect(inserirPedido(ORG_LIVE)).toContain("billing_assinatura_pela_stripe");
    sql(`update public.billing_contracts set stripe_assinatura_encerrada_em = now() where organization_id = '${ORG_BR_STRIPE}';`);
    expect(inserirPedido(ORG_BR_STRIPE)).not.toContain("billing_assinatura_pela_stripe");
  });

  it("a função do gatilho não é alcançável pela anon key nem por sessão de usuário", () => {
    for (const papel of ["anon", "authenticated"]) {
      expect(sql(`select has_function_privilege('${papel}', 'public.fn_billing_pedido_respeita_provedor()', 'execute');`)).toBe("f");
    }
  });
});
