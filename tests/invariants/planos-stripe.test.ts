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
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

const ORG_A = "a1130000-0000-4000-8000-0000000000a1";
const ORG_B = "a1130000-0000-4000-8000-0000000000b2";
const ORG_ASAAS = "a1130000-0000-4000-8000-0000000000c3";
const ORG_ATRASO = "a1130000-0000-4000-8000-0000000000d4";
const ORG_LIVE = "a1130000-0000-4000-8000-0000000000e5";
const ORG_MORTA = "a1130000-0000-4000-8000-0000000000f6";
const ORG_BR_STRIPE = "a1130000-0000-4000-8000-0000000000a7";
const ORG_PIX = "a1130000-0000-4000-8000-0000000000a8";
const ORG_ASAAS_DEPOIS = "a1130000-0000-4000-8000-0000000000a9";
const ORG_UPD = "a1130000-0000-4000-8000-0000000000aa";
const ORG_CHECKOUT_MORTO = "a1130000-0000-4000-8000-0000000000ab";
const ORG_RENOVA = "a1130000-0000-4000-8000-0000000000b1";
const ORG_COMPRA = "a1130000-0000-4000-8000-0000000000b3";
const ORG_OUTRA_SUB = "a1130000-0000-4000-8000-0000000000b4";
const ORG_SEM_COMPRA = "a1130000-0000-4000-8000-0000000000b5";
const ORG_PISO = "a1130000-0000-4000-8000-0000000000b6";
const ORG_PRECO_SOBE = "a1130000-0000-4000-8000-0000000000b7";
const ORG_ESTORNO = "a1130000-0000-4000-8000-0000000000b8";
const ORG_BARATO = "a1130000-0000-4000-8000-0000000000b9";
const ORG_SEM_PRECO = "a1130000-0000-4000-8000-0000000000c1";
const ORG_SUB_ALHEIA = "a1130000-0000-4000-8000-0000000000c2";
const ORG_PARCIAL = "a1130000-0000-4000-8000-0000000000c5";
const ORG_COMPRA_BAIXA = "a1130000-0000-4000-8000-0000000000c4";
const ORG_REEMBOLSO_ANTES = "a1130000-0000-4000-8000-0000000000c6";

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
  prepararOrg(ORG_PIX, "cus_i1130h");
  prepararOrg(ORG_ASAAS_DEPOIS, "cus_i1130i");
  prepararOrg(ORG_UPD, "cus_i1130j");
  prepararOrg(ORG_CHECKOUT_MORTO, "cus_i1130k");
  prepararOrg(ORG_RENOVA, "cus_i1130r");
  prepararOrg(ORG_COMPRA, "cus_i1130s");
  prepararOrg(ORG_OUTRA_SUB, "cus_i1130t");
  prepararOrg(ORG_SEM_COMPRA, "cus_i1130u");
  prepararOrg(ORG_PISO, "cus_i1130v");
  prepararOrg(ORG_PRECO_SOBE, "cus_i1130w");
  prepararOrg(ORG_ESTORNO, "cus_i1130x");
  prepararOrg(ORG_BARATO, "cus_i1130y");
  prepararOrg(ORG_SEM_PRECO, "cus_i1130z");
  prepararOrg(ORG_SUB_ALHEIA, "cus_i1130za");
  prepararOrg(ORG_PARCIAL, "cus_i1130zb");
  prepararOrg(ORG_COMPRA_BAIXA, "cus_i1130zc");
  prepararOrg(ORG_REEMBOLSO_ANTES, "cus_i1130zd");
});

/** Outro plano ativo, diferente do plano do contrato da organização (o da Stripe de troca). */
function outroPlano(org: string): string {
  const id = sql(`
    select p.id from public.billing_plans p
     where p.active
       and p.id is distinct from (select plan_id from public.billing_contracts where organization_id = '${org}')
     order by p.price_monthly_cents nulls last limit 1;`);
  expect(id, "nenhum outro plano ativo para a troca").toMatch(/^[0-9a-f-]{36}$/);
  return id;
}

/** Pix anual pago (pagamento manual registrado: mesma régua de período pago do Asaas). */
function pixAnualPago(org: string): void {
  sql(`select public.fn_billing_registrar_pagamento('${org}'::uuid, (current_date + 300), 99900, gen_random_uuid(), 'i1130 pix anual', null);`);
}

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
    "fn_billing_stripe_cancelamentos_pendentes(text, integer)",
    "fn_billing_stripe_marcar_cancelamento_feito(uuid, text)",
    "fn_billing_stripe_registrar_falha_de_cancelamento(uuid, text)",
  ])("%s", (assinatura) => {
    for (const papel of ["anon", "authenticated"]) {
      expect(sql(`select has_function_privilege('${papel}', 'public.${assinatura}', 'execute');`)).toBe("f");
    }
    expect(sql(`select has_function_privilege('service_role', 'public.${assinatura}', 'execute');`)).toBe("t");
  });

  // Internas do corte do estorno total (D-086): deny-all, como as do Asaas.
  it.each([
    "fn_billing_cortar_contrato_por_estorno(uuid, uuid, text, uuid, text, text)",
    "fn_billing_stripe_estorno_do_periodo_vigente(uuid, uuid)",
    "fn_billing_stripe_cortar_por_estorno(uuid, uuid)",
    "fn_billing_asaas_cortar_por_estorno_total(uuid, text, text, uuid, timestamptz, timestamptz, boolean)",
    "fn_billing_asaas_devolver_carencia(uuid, uuid)",
  ])("%s é deny-all", (assinatura) => {
    for (const papel of ["anon", "authenticated", "service_role"]) {
      expect(sql(`select has_function_privilege('${papel}', 'public.${assinatura}', 'execute');`)).toBe("f");
    }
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

describe("1130: livemode do evento x modo da chave (achado 3 + reauditoria)", () => {
  function aplicarCru(eventId: string, modo: string, dados: Record<string, unknown>): string | null {
    const json = JSON.stringify(dados).replace(/'/g, "''");
    return erroDe(`select public.fn_billing_stripe_aplicar_evento('${eventId}', 'invoice.paid', '${modo}', '${json}'::jsonb);`);
  }

  it.each([
    ["evento de produção (livemode true) com chave de teste", "teste", true, "evt_i1130e1"],
    ["evento sem livemode", "teste", null, "evt_i1130e2"],
    ["evento de teste com chave de produção", "producao", false, "evt_i1130e3"],
  ] as const)("%s: recusado SEM recibo (a Stripe reentrega), nada aplicado", (_rotulo, modo, livemode, id) => {
    const inv = id.replace("evt_", "in_");
    const dados: Record<string, unknown> = { ...dadosPagos(ORG_LIVE, "cus_i1130e", "sub_i1130e", inv) };
    if (livemode !== null) dados.livemode = livemode;
    expect(aplicarCru(id, modo, dados)).toContain("billing_livemode_divergente");
    expect(sql(`select count(*) from public.billing_stripe_eventos where event_id = '${id}';`)).toBe("0");
    expect(sql(`select count(*) from public.billing_payments where stripe_invoice_id = '${inv}';`)).toBe("0");
    expect(sql(`select status || '|' || coalesce(gateway, '-') from public.billing_contracts where organization_id = '${ORG_LIVE}';`)).toBe("avaliacao|-");
  });

  it("corrigida a chave, a reentrega do MESMO evento é aplicada (não ficou recibo definitivo)", () => {
    const r = aplicar("evt_i1130e1", "invoice.paid", dadosPagos(ORG_LIVE, "cus_i1130e", "sub_i1130e", "in_i1130e1"));
    expect(r.resultado).toBe("aplicado");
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

describe("1130 (reauditoria 1): Stripe de outro plano por cima de período pago vigente", () => {
  it("Pix anual pago: período vigente e impedimento de troca de gateway", () => {
    pixAnualPago(ORG_PIX);
    expect(sql(`select status from public.billing_contracts where organization_id = '${ORG_PIX}';`)).toBe("ativa");
    expect(sql(`select public.fn_billing_periodo_pago_vigente('${ORG_PIX}'::uuid);`)).toBe("t");
    expect(sql(`select public.fn_billing_impedimento_de_troca_de_gateway('${ORG_PIX}'::uuid);`)).toBe("periodo_pago_vigente");
  });

  it.each(["checkout.session.completed", "invoice.paid"])("%s de outro plano: divergente com alarme, plano e período intactos", (tipo) => {
    const antes = sql(`select plan_id::text || '|' || current_period_end::text || '|' || coalesce(stripe_subscription_id, '-') from public.billing_contracts where organization_id = '${ORG_PIX}';`);
    const id = tipo === "invoice.paid" ? "evt_i1130h2" : "evt_i1130h1";
    const r = aplicar(id, tipo, { ...dadosPagos(ORG_PIX, "cus_i1130h", "sub_i1130h", "in_i1130h1"), plan_id: outroPlano(ORG_PIX) });
    expect(r.resultado).toBe("divergente");
    expect(r.alarme).toBe("troca_de_plano_com_periodo_vigente");
    expect(sql(`select plan_id::text || '|' || current_period_end::text || '|' || coalesce(stripe_subscription_id, '-') from public.billing_contracts where organization_id = '${ORG_PIX}';`)).toBe(antes);
    expect(sql(`select count(*) from public.billing_payments where stripe_invoice_id = 'in_i1130h1';`)).toBe("0");
  });

  it("sem período pago (avaliação), nada impede", () => {
    expect(sql(`select coalesce(public.fn_billing_impedimento_de_troca_de_gateway('${ORG_UPD}'::uuid), 'nada');`)).toBe("nada");
  });

  it("as funções novas não são alcançáveis pela anon key nem por sessão de usuário", () => {
    for (const f of ["fn_billing_periodo_pago_vigente(uuid)", "fn_billing_impedimento_de_troca_de_gateway(uuid)"]) {
      for (const papel of ["anon", "authenticated"]) {
        expect(sql(`select has_function_privilege('${papel}', 'public.${f}', 'execute');`)).toBe("f");
      }
      expect(sql(`select has_function_privilege('service_role', 'public.${f}', 'execute');`)).toBe("t");
    }
  });
});

describe("1130 (reauditoria 4): status da assinatura no checkout e no subscription.updated", () => {
  it("checkout.session.completed de assinatura incomplete_expired: ignorado, não vincula", () => {
    const r = aplicar("evt_i1130k1", "checkout.session.completed", { ...dadosPagos(ORG_CHECKOUT_MORTO, "cus_i1130k", "sub_i1130k", "in_x"), status_assinatura: "incomplete_expired" });
    expect(r.resultado).toBe("ignorado");
    expect(r.motivo).toBe("assinatura_encerrada_na_stripe");
    expect(sql(`select coalesce(stripe_subscription_id, '-') from public.billing_contracts where organization_id = '${ORG_CHECKOUT_MORTO}';`)).toBe("-");
  });

  it("subscription.updated com status canceled grava o encerramento (a Stripe não fica viva para sempre)", () => {
    sql(`update public.billing_contracts set stripe_subscription_id = 'sub_i1130j', stripe_assinatura_encerrada_em = null where organization_id = '${ORG_UPD}';`);
    const r = aplicar("evt_i1130j1", "customer.subscription.updated", { ...dadosPagos(ORG_UPD, "cus_i1130j", "sub_i1130j", "in_x"), status_assinatura: "canceled" });
    expect(r.resultado).toBe("aplicado");
    expect(sql(`select (stripe_assinatura_encerrada_em is not null) || '|' || cancel_at_period_end from public.billing_contracts where organization_id = '${ORG_UPD}';`)).toBe("true|true");
  });
});

describe("1130 (reauditoria 2): fatura do Asaas paga depois que a Stripe ficou viva", () => {
  function registrarEAplicar(eventId: string, pagamento: string, confirmacao: string): string {
    sql(`select public.fn_billing_asaas_registrar_evento('${eventId}', 'PAYMENT_CONFIRMED', '${pagamento}', 'sandbox', 'webhook', '{}'::jsonb);`);
    sql(`select public.fn_billing_asaas_reservar_eventos(50, 300);`);
    const [id, lease] = sql(`select id, lease_token from public.asaas_webhook_events where event_id = '${eventId}';`).split("|");
    return sql(`select public.fn_billing_asaas_aplicar_evento('${(id ?? "").trim()}'::uuid, '${(lease ?? "").trim()}'::uuid, ${confirmacao});`);
  }

  it("pedido aberto no Asaas (país BR), Stripe vira viva, o Asaas confirma: divergente com assinatura_duplicada, nada concedido", () => {
    sql(`
      update public.organizations set country = null where id = '${ORG_ASAAS_DEPOIS}';
      select public.fn_billing_definir_compra_pelo_cliente(true, null);
      select public.fn_billing_definir_a_venda('pro', true, null);
      update public.billing_settings set asaas_sandbox_concede = true where id = 1;
      select public.fn_billing_criar_pedido('${ORG_ASAAS_DEPOIS}'::uuid, 'assinatura', 'pro', 'monthly', null, 'CREDIT_CARD', 'sandbox', gen_random_uuid(), null);
    `);
    const pedido = sql(`select id from public.billing_orders where organization_id = '${ORG_ASAAS_DEPOIS}' and status = 'criado' order by created_at desc limit 1;`);
    sql(`select public.fn_billing_pedido_registrar_cobranca('${ORG_ASAAS_DEPOIS}'::uuid, '${pedido}'::uuid, 'pay_i1130i', 'sub_asaasi1130i', null);`);
    // Pedido com cobrança em aberto também impede a troca de gateway.
    expect(sql(`select public.fn_billing_impedimento_de_troca_de_gateway('${ORG_ASAAS_DEPOIS}'::uuid);`)).toBe("pedido_de_assinatura_aberto");

    sql(`update public.billing_contracts set stripe_subscription_id = 'sub_i1130i', stripe_assinatura_encerrada_em = null where organization_id = '${ORG_ASAAS_DEPOIS}';`);
    const r = registrarEAplicar(
      "evt-i1130-asaas-1",
      "pay_i1130i",
      `jsonb_build_object('id','pay_i1130i','status','CONFIRMED','value',199.00,'dueDate',to_char(current_date,'YYYY-MM-DD'),'subscription','sub_asaasi1130i','externalReference','HC:ord:${pedido}')`,
    );
    expect(r).toContain('"resultado": "divergente"');
    expect(r).toContain("assinatura_duplicada");
    expect(sql(`select coalesce(asaas_subscription_id, '-') || '|' || status from public.billing_contracts where organization_id = '${ORG_ASAAS_DEPOIS}';`)).toBe("-|avaliacao");
    expect(sql(`select count(*) from public.billing_payments where organization_id = '${ORG_ASAAS_DEPOIS}';`)).toBe("0");
  });
});

describe("1130 (reauditoria 3): renovação da assinatura viva depois da troca de plano pelo admin", () => {
  const contrato = (org: string) =>
    sql(`select plan_id::text || '|' || status || '|' || coalesce(stripe_subscription_id, '-') from public.billing_contracts where organization_id = '${org}';`);

  it("invoice.paid da renovação renova o período e grava o pagamento mantendo o plano do contrato, com alarme", () => {
    // Compra: primeira fatura da assinatura, plano do metadata (pro).
    const primeira = aplicar("evt_i1130r1", "invoice.paid", {
      ...dadosPagos(ORG_RENOVA, "cus_i1130r", "sub_i1130r", "in_i1130r1"),
      motivo_da_fatura: "subscription_create",
    });
    expect(primeira.resultado).toBe("aplicado");
    expect(contrato(ORG_RENOVA)).toBe(`${plano()}|ativa|sub_i1130r`);

    // O admin da plataforma troca o plano do contrato (planoDaOrganizacao.ts → fn_billing_trocar_plano).
    const planoDoAdmin = outroPlano(ORG_RENOVA);
    const codigo = sql(`select code from public.billing_plans where id = '${planoDoAdmin}';`);
    sql(`select public.fn_billing_trocar_plano('${ORG_RENOVA}'::uuid, '${codigo}', null);`);
    expect(contrato(ORG_RENOVA)).toBe(`${planoDoAdmin}|ativa|sub_i1130r`);
    // A pré-condição da auditoria: o período da fatura anterior ainda está vigente.
    expect(sql(`select public.fn_billing_periodo_pago_vigente('${ORG_RENOVA}'::uuid);`)).toBe("t");

    const eventosDePlano = () =>
      sql(`select count(*) from public.billing_contract_eventos where organization_id = '${ORG_RENOVA}' and tipo = 'plano' and motivo = 'stripe_invoice_paid';`);
    const eventosDePlanoAntes = eventosDePlano();
    const fimAntes = epoch(`(select current_period_end from public.billing_contracts where organization_id = '${ORG_RENOVA}')`);
    const renovacao = aplicar("evt_i1130r2", "invoice.paid", {
      ...dadosPagos(ORG_RENOVA, "cus_i1130r", "sub_i1130r", "in_i1130r2"),
      periodo_inicio: epoch("now() + interval '29 days'"),
      periodo_fim: epoch("now() + interval '60 days'"),
      motivo_da_fatura: "subscription_cycle",
    });
    expect(renovacao.resultado).toBe("aplicado");
    expect(renovacao.alarme).toBe("plano_do_metadata_diverge_do_contrato");
    expect(contrato(ORG_RENOVA)).toBe(`${planoDoAdmin}|ativa|sub_i1130r`);
    expect(epoch(`(select current_period_end from public.billing_contracts where organization_id = '${ORG_RENOVA}')`)).toBeGreaterThan(fimAntes);
    expect(sql(`select count(*) from public.billing_payments where stripe_invoice_id = 'in_i1130r2';`)).toBe("1");
    // Nenhum evento novo de troca de plano pela Stripe (o plano do contrato não mudou na renovação).
    expect(eventosDePlano()).toBe(eventosDePlanoAntes);
    expect(sql(`select motivo from public.billing_stripe_eventos where event_id = 'evt_i1130r2';`)).toBe("plano_do_metadata_diverge_do_contrato");
  });

  it("fatura sem motivo_da_fatura conta como COMPRA: outro plano com período vigente é divergente, nada gravado", () => {
    const antes = sql(`select plan_id::text || '|' || current_period_end::text from public.billing_contracts where organization_id = '${ORG_RENOVA}';`);
    const r = aplicar("evt_i1130r3", "invoice.paid", {
      ...dadosPagos(ORG_RENOVA, "cus_i1130r", "sub_i1130r", "in_i1130r3"),
      periodo_inicio: epoch("now() + interval '59 days'"),
      periodo_fim: epoch("now() + interval '90 days'"),
    });
    expect(r.resultado).toBe("divergente");
    expect(r.alarme).toBe("troca_de_plano_com_periodo_vigente");
    expect(sql(`select plan_id::text || '|' || current_period_end::text from public.billing_contracts where organization_id = '${ORG_RENOVA}';`)).toBe(antes);
    expect(sql(`select count(*) from public.billing_payments where stripe_invoice_id = 'in_i1130r3';`)).toBe("0");
  });

  it("primeira fatura depois do checkout (assinatura já ligada) é a compra: o plano do metadata vale, sem alarme", () => {
    const planoDaAvaliacao = sql(`select plan_id from public.billing_contracts where organization_id = '${ORG_COMPRA}';`);
    const planoComprado = outroPlano(ORG_COMPRA);
    const base = { ...dadosPagos(ORG_COMPRA, "cus_i1130s", "sub_i1130s", "in_i1130s1"), plan_id: planoComprado };
    expect(aplicar("evt_i1130s1", "checkout.session.completed", base).resultado).toBe("aplicado");
    // O checkout liga a assinatura sem trocar o plano: a primeira fatura chega com a assinatura já viva.
    expect(contrato(ORG_COMPRA)).toBe(`${planoDaAvaliacao}|avaliacao|sub_i1130s`);
    const r = aplicar("evt_i1130s2", "invoice.paid", { ...base, motivo_da_fatura: "subscription_create" });
    expect(r.resultado).toBe("aplicado");
    expect(r.alarme ?? null).toBeNull();
    expect(contrato(ORG_COMPRA)).toBe(`${planoComprado}|ativa|sub_i1130s`);
  });

  it("assinatura DIFERENTE da do contrato, de outro plano, com período vigente: continua divergente", () => {
    expect(
      aplicar("evt_i1130t1", "invoice.paid", {
        ...dadosPagos(ORG_OUTRA_SUB, "cus_i1130t", "sub_i1130t1", "in_i1130t1"),
        motivo_da_fatura: "subscription_create",
      }).resultado,
    ).toBe("aplicado");
    // A assinatura do contrato encerra na Stripe; o período pago segue vigente.
    expect(
      aplicar("evt_i1130t2", "customer.subscription.deleted", { organization_id: ORG_OUTRA_SUB, customer: "cus_i1130t", subscription: "sub_i1130t1" }).resultado,
    ).toBe("aplicado");
    expect(sql(`select public.fn_billing_periodo_pago_vigente('${ORG_OUTRA_SUB}'::uuid);`)).toBe("t");

    const antes = sql(`select plan_id::text || '|' || current_period_end::text from public.billing_contracts where organization_id = '${ORG_OUTRA_SUB}';`);
    const r = aplicar("evt_i1130t3", "invoice.paid", {
      ...dadosPagos(ORG_OUTRA_SUB, "cus_i1130t", "sub_i1130t2", "in_i1130t3"),
      plan_id: outroPlano(ORG_OUTRA_SUB),
      motivo_da_fatura: "subscription_cycle",
    });
    expect(r.resultado).toBe("divergente");
    expect(r.alarme).toBe("troca_de_plano_com_periodo_vigente");
    expect(sql(`select plan_id::text || '|' || current_period_end::text from public.billing_contracts where organization_id = '${ORG_OUTRA_SUB}';`)).toBe(antes);
    expect(sql(`select count(*) from public.billing_payments where stripe_invoice_id = 'in_i1130t3';`)).toBe("0");
  });
});

describe("1130 (auditoria, achado baixo): renovação só com a compra da mesma assinatura já aplicada", () => {
  const PRECO_USD = 4900;
  let precoAnterior = "";

  beforeAll(() => {
    precoAnterior = sql(`select coalesce(price_monthly_usd_cents::text, 'null') from public.billing_plans where id = '${plano()}';`);
    sql(`update public.billing_plans set price_monthly_usd_cents = ${PRECO_USD} where id = '${plano()}';`);
  });
  afterAll(() => {
    sql(`update public.billing_plans set price_monthly_usd_cents = ${precoAnterior} where id = '${plano()}';`);
  });

  it("1ª fatura nunca aplicada + fatura subscription_cycle: não concede o plano do contrato pela isenção de renovação", () => {
    const planoDaAvaliacao = sql(`select plan_id from public.billing_contracts where organization_id = '${ORG_SEM_COMPRA}';`);
    const planoDaAssinatura = outroPlano(ORG_SEM_COMPRA);
    const base = { ...dadosPagos(ORG_SEM_COMPRA, "cus_i1130u", "sub_i1130u", "in_i1130u1"), plan_id: planoDaAssinatura };
    // O checkout liga a assinatura; a primeira fatura chega zerada (cupom) e não é aplicada.
    expect(aplicar("evt_i1130u1", "checkout.session.completed", base).resultado).toBe("aplicado");
    expect(aplicar("evt_i1130u2", "invoice.paid", { ...base, valor_cents: 0, motivo_da_fatura: "subscription_create" }).resultado).toBe("ignorado");
    expect(sql(`select count(*) from public.billing_payments where organization_id = '${ORG_SEM_COMPRA}';`)).toBe("0");

    const r = aplicar("evt_i1130u3", "invoice.paid", {
      ...base,
      invoice_id: "in_i1130u2",
      periodo_inicio: epoch("now() + interval '29 days'"),
      periodo_fim: epoch("now() + interval '60 days'"),
      motivo_da_fatura: "subscription_cycle",
    });
    // Passa pela régua de COMPRA: o plano é o pago (o do metadata), nunca o plano do contrato concedido sem compra.
    expect(r.alarme ?? null).toBeNull();
    expect(sql(`select plan_id from public.billing_contracts where organization_id = '${ORG_SEM_COMPRA}';`)).not.toBe(planoDaAvaliacao);
    expect(sql(`select plan_id from public.billing_contracts where organization_id = '${ORG_SEM_COMPRA}';`)).toBe(planoDaAssinatura);
    expect(sql(`select coalesce(stripe_subscription_id, '-') from public.billing_payments where stripe_invoice_id = 'in_i1130u2';`)).toBe("sub_i1130u");
  });

  it("renovação com valor abaixo do preço em USD do ciclo: divergente com alarme, nada gravado, período intacto", () => {
    expect(
      aplicar("evt_i1130v1", "invoice.paid", {
        ...dadosPagos(ORG_PISO, "cus_i1130v", "sub_i1130v", "in_i1130v1"),
        motivo_da_fatura: "subscription_create",
      }).resultado,
    ).toBe("aplicado");
    const antes = sql(`select plan_id::text || '|' || status || '|' || current_period_end::text from public.billing_contracts where organization_id = '${ORG_PISO}';`);

    const r = aplicar("evt_i1130v2", "invoice.paid", {
      ...dadosPagos(ORG_PISO, "cus_i1130v", "sub_i1130v", "in_i1130v2"),
      valor_cents: PRECO_USD - 1,
      periodo_inicio: epoch("now() + interval '29 days'"),
      periodo_fim: epoch("now() + interval '60 days'"),
      motivo_da_fatura: "subscription_cycle",
    });
    expect(r.resultado).toBe("divergente");
    expect(r.alarme).toBe("renovacao_valor_abaixo_do_ciclo");
    expect(sql(`select plan_id::text || '|' || status || '|' || current_period_end::text from public.billing_contracts where organization_id = '${ORG_PISO}';`)).toBe(antes);
    expect(sql(`select count(*) from public.billing_payments where stripe_invoice_id = 'in_i1130v2';`)).toBe("0");
    expect(sql(`select resultado || '|' || motivo from public.billing_stripe_eventos where event_id = 'evt_i1130v2';`)).toBe("divergente|renovacao_valor_abaixo_do_ciclo");
  });

  it("renovação legítima (compra aplicada, subscription_cycle, valor no preço): mantém o plano e estende o período", () => {
    const planoAntes = sql(`select plan_id from public.billing_contracts where organization_id = '${ORG_PISO}';`);
    const fimAntes = epoch(`(select current_period_end from public.billing_contracts where organization_id = '${ORG_PISO}')`);
    const r = aplicar("evt_i1130v3", "invoice.paid", {
      ...dadosPagos(ORG_PISO, "cus_i1130v", "sub_i1130v", "in_i1130v3"),
      valor_cents: PRECO_USD,
      periodo_inicio: epoch("now() + interval '29 days'"),
      periodo_fim: epoch("now() + interval '60 days'"),
      motivo_da_fatura: "subscription_cycle",
    });
    expect(r.resultado).toBe("aplicado");
    expect(r.alarme ?? null).toBeNull();
    expect(sql(`select plan_id::text || '|' || status from public.billing_contracts where organization_id = '${ORG_PISO}';`)).toBe(`${planoAntes}|ativa`);
    expect(epoch(`(select current_period_end from public.billing_contracts where organization_id = '${ORG_PISO}')`)).toBeGreaterThan(fimAntes);
    expect(sql(`select count(*) from public.billing_payments where stripe_invoice_id = 'in_i1130v3';`)).toBe("1");
  });

  it("o preço do catálogo sobe depois da compra: a renovação pelo valor antigo continua concedida", () => {
    expect(
      aplicar("evt_i1130w1", "invoice.paid", {
        ...dadosPagos(ORG_PRECO_SOBE, "cus_i1130w", "sub_i1130w", "in_i1130w1"),
        valor_cents: PRECO_USD,
        motivo_da_fatura: "subscription_create",
      }).resultado,
    ).toBe("aplicado");
    sql(`update public.billing_plans set price_monthly_usd_cents = ${PRECO_USD + 1000} where id = '${plano()}';`);
    try {
      const fimAntes = epoch(`(select current_period_end from public.billing_contracts where organization_id = '${ORG_PRECO_SOBE}')`);
      const r = aplicar("evt_i1130w2", "invoice.paid", {
        ...dadosPagos(ORG_PRECO_SOBE, "cus_i1130w", "sub_i1130w", "in_i1130w2"),
        valor_cents: PRECO_USD,
        periodo_inicio: epoch("now() + interval '29 days'"),
        periodo_fim: epoch("now() + interval '60 days'"),
        motivo_da_fatura: "subscription_cycle",
      });
      expect(r.resultado).toBe("aplicado");
      expect(r.alarme ?? null).toBeNull();
      expect(epoch(`(select current_period_end from public.billing_contracts where organization_id = '${ORG_PRECO_SOBE}')`)).toBeGreaterThan(fimAntes);
      expect(sql(`select count(*) from public.billing_payments where stripe_invoice_id = 'in_i1130w2';`)).toBe("1");
      // Abaixo dos dois (cupom na renovação): continua divergente.
      const abaixo = aplicar("evt_i1130w3", "invoice.paid", {
        ...dadosPagos(ORG_PRECO_SOBE, "cus_i1130w", "sub_i1130w", "in_i1130w3"),
        valor_cents: PRECO_USD - 1,
        periodo_inicio: epoch("now() + interval '59 days'"),
        periodo_fim: epoch("now() + interval '90 days'"),
        motivo_da_fatura: "subscription_cycle",
      });
      expect(abaixo.resultado).toBe("divergente");
      expect(abaixo.alarme).toBe("renovacao_valor_abaixo_do_ciclo");
    } finally {
      sql(`update public.billing_plans set price_monthly_usd_cents = ${PRECO_USD} where id = '${plano()}';`);
    }
  });

  it("a compra foi estornada: a renovação seguinte vai pela régua de compra", () => {
    expect(
      aplicar("evt_i1130x1", "invoice.paid", {
        ...dadosPagos(ORG_ESTORNO, "cus_i1130x", "sub_i1130x", "in_i1130x1"),
        motivo_da_fatura: "subscription_create",
      }).resultado,
    ).toBe("aplicado");
    // Reembolso total pelo painel da Stripe: charge.refunded, pelo caminho real da função.
    const contratoAntes = sql(`select plan_id::text || '|' || status || '|' || current_period_end::text from public.billing_contracts where organization_id = '${ORG_ESTORNO}';`);
    const reembolso = aplicar("evt_i1130x1r", "charge.refunded", {
      customer: "cus_i1130x",
      invoice_id: "in_i1130x1",
      valor_reembolsado_cents: 4900,
      moeda: "USD",
    });
    expect(reembolso).toMatchObject({ resultado: "aplicado", organization_id: ORG_ESTORNO, alarme: "estorno_confirmado", valor_cents: 4900 });
    expect(
      sql(`select r.status || '|' || r.gross_cents || '|' || r.origem from public.billing_payments r
             join public.billing_payments o on o.id = r.estorna_pagamento_id where o.stripe_invoice_id = 'in_i1130x1';`),
    ).toBe("REFUNDED|4900|stripe");
    // D-086: o estorno total do pagamento do período vigente corta o plano na hora, e o período pago deixa de valer.
    expect(contratoAntes.split("|")[1]).toBe("ativa");
    expect(sql(`select status || '|' || (current_period_end <= now()) from public.billing_contracts where organization_id = '${ORG_ESTORNO}';`)).toBe("cancelada|true");
    expect(reembolso).toMatchObject({ corte: "estorno_cortou_acesso", cancelar_assinatura: "sub_i1130x" });
    expect(sql(`select public.fn_billing_periodo_pago_vigente('${ORG_ESTORNO}'::uuid);`)).toBe("f");
    // Outro evento do mesmo reembolso (fora de ordem ou repetido com outro id): sem segunda linha.
    expect(aplicar("evt_i1130x1s", "charge.refunded", { customer: "cus_i1130x", invoice_id: "in_i1130x1", valor_reembolsado_cents: 4900, moeda: "USD" }).resultado).toBe("ja_aplicado");
    expect(sql(`select count(*) from public.billing_payments r join public.billing_payments o on o.id = r.estorna_pagamento_id where o.stripe_invoice_id = 'in_i1130x1';`)).toBe("1");

    const planoDaAssinatura = outroPlano(ORG_ESTORNO);
    const r = aplicar("evt_i1130x2", "invoice.paid", {
      ...dadosPagos(ORG_ESTORNO, "cus_i1130x", "sub_i1130x", "in_i1130x2"),
      plan_id: planoDaAssinatura,
      periodo_inicio: epoch("now() + interval '29 days'"),
      periodo_fim: epoch("now() + interval '60 days'"),
      motivo_da_fatura: "subscription_cycle",
    });
    // Renovação manteria o plano do contrato com o alarme plano_do_metadata_diverge_do_contrato;
    // como compra, vale o plano pago (o do metadata), sem esse alarme.
    expect(r.resultado).toBe("aplicado");
    expect(r.alarme ?? null).toBeNull();
    expect(sql(`select plan_id from public.billing_contracts where organization_id = '${ORG_ESTORNO}';`)).toBe(planoDaAssinatura);
    // O novo pagamento devolve a carência que o corte da Stripe zerou (fn_billing_asaas_devolver_carencia, motivo estorno_stripe).
    expect(
      sql(`select count(*) from public.billing_contract_eventos where organization_id = '${ORG_ESTORNO}' and tipo = 'carencia' and motivo = 'estorno_stripe';`),
    ).toBe("1");
    expect(
      sql(`select count(*) from public.billing_contract_eventos where organization_id = '${ORG_ESTORNO}' and tipo = 'carencia' and motivo = 'reativacao_por_pagamento';`),
    ).toBe("1");
    expect(sql(`select coalesce(bloqueio_a_partir_de > now(), true) from public.billing_contracts where organization_id = '${ORG_ESTORNO}';`)).toBe("t");
  });

  it("catálogo abaixo do último pago: o admin trocou para um plano mais barato e a renovação pelo preço novo passa", () => {
    expect(
      aplicar("evt_i1130y1", "invoice.paid", {
        ...dadosPagos(ORG_BARATO, "cus_i1130y", "sub_i1130y", "in_i1130y1"),
        valor_cents: PRECO_USD,
        motivo_da_fatura: "subscription_create",
      }).resultado,
    ).toBe("aplicado");
    const barato = outroPlano(ORG_BARATO);
    const precoAntigo = sql(`select coalesce(price_monthly_usd_cents::text, 'null') from public.billing_plans where id = '${barato}';`);
    sql(`update public.billing_plans set price_monthly_usd_cents = ${PRECO_USD - 2000} where id = '${barato}';`);
    try {
      const codigo = sql(`select code from public.billing_plans where id = '${barato}';`);
      sql(`select public.fn_billing_trocar_plano('${ORG_BARATO}'::uuid, '${codigo}', null);`);
      const r = aplicar("evt_i1130y2", "invoice.paid", {
        ...dadosPagos(ORG_BARATO, "cus_i1130y", "sub_i1130y", "in_i1130y2"),
        valor_cents: PRECO_USD - 2000,
        periodo_inicio: epoch("now() + interval '29 days'"),
        periodo_fim: epoch("now() + interval '60 days'"),
        motivo_da_fatura: "subscription_cycle",
      });
      expect(r.resultado).toBe("aplicado");
      expect(r.alarme).toBe("plano_do_metadata_diverge_do_contrato");
      expect(sql(`select plan_id from public.billing_contracts where organization_id = '${ORG_BARATO}';`)).toBe(barato);
    } finally {
      sql(`update public.billing_plans set price_monthly_usd_cents = ${precoAntigo} where id = '${barato}';`);
    }
  });

  it("preço USD nulo no plano do contrato: o piso é o último pago", () => {
    const semPreco = outroPlano(ORG_SEM_PRECO);
    const precoAntigo = sql(`select coalesce(price_monthly_usd_cents::text, 'null') from public.billing_plans where id = '${semPreco}';`);
    sql(`update public.billing_plans set price_monthly_usd_cents = null where id = '${semPreco}';`);
    try {
    const base = { ...dadosPagos(ORG_SEM_PRECO, "cus_i1130z", "sub_i1130z", "in_i1130z1"), plan_id: semPreco };
    expect(aplicar("evt_i1130z1", "invoice.paid", { ...base, motivo_da_fatura: "subscription_create" }).resultado).toBe("aplicado");
    const abaixo = aplicar("evt_i1130z2", "invoice.paid", {
      ...base,
      invoice_id: "in_i1130z2",
      valor_cents: 4899,
      periodo_inicio: epoch("now() + interval '29 days'"),
      periodo_fim: epoch("now() + interval '60 days'"),
      motivo_da_fatura: "subscription_cycle",
    });
    expect(abaixo.resultado).toBe("divergente");
    expect(abaixo.alarme).toBe("renovacao_valor_abaixo_do_ciclo");
    const igual = aplicar("evt_i1130z3", "invoice.paid", {
      ...base,
      invoice_id: "in_i1130z3",
      valor_cents: 4900,
      periodo_inicio: epoch("now() + interval '29 days'"),
      periodo_fim: epoch("now() + interval '60 days'"),
      motivo_da_fatura: "subscription_cycle",
    });
    expect(igual.resultado).toBe("aplicado");
    expect(igual.alarme ?? null).toBeNull();
    } finally {
      sql(`update public.billing_plans set price_monthly_usd_cents = ${precoAntigo} where id = '${semPreco}';`);
    }
  });

  it("a mesma sub_ com pagamento em OUTRA organização não habilita renovação aqui", () => {
    // Pagamento da assinatura gravado em B (direto: o índice único do contrato impede ligar a mesma sub_ às duas).
    sql(`
      insert into public.billing_payments (
        organization_id, contract_id, stripe_invoice_id, stripe_subscription_id, stripe_motivo_da_fatura,
        gross_cents, currency, status, paid_at, billing_period_start, billing_period_end, chave, nota, origem
      )
      select '${ORG_B}', c.id, 'in_i1130zaalheia', 'sub_i1130za', 'subscription_create',
             4900, 'USD', 'RECEIVED', now(), now() - interval '1 hour', now() + interval '30 days', gen_random_uuid(), 'i1130 pagamento alheio', 'stripe'
        from public.billing_contracts c where c.organization_id = '${ORG_B}';`);
    const planoDaAvaliacao = sql(`select plan_id from public.billing_contracts where organization_id = '${ORG_SUB_ALHEIA}';`);
    const planoDaAssinatura = outroPlano(ORG_SUB_ALHEIA);
    const base = { ...dadosPagos(ORG_SUB_ALHEIA, "cus_i1130za", "sub_i1130za", "in_i1130za1"), plan_id: planoDaAssinatura };
    expect(aplicar("evt_i1130za1", "checkout.session.completed", base).resultado).toBe("aplicado");
    const r = aplicar("evt_i1130za2", "invoice.paid", { ...base, motivo_da_fatura: "subscription_cycle" });
    // Régua de compra: o plano pago (metadata), sem o alarme da renovação.
    expect(r.resultado).toBe("aplicado");
    expect(r.alarme ?? null).toBeNull();
    expect(sql(`select plan_id from public.billing_contracts where organization_id = '${ORG_SUB_ALHEIA}';`)).not.toBe(planoDaAvaliacao);
  });

  it("reembolso parcial: o pagamento continua valendo, o valor fica no recibo; disputa só alarma; customer de outra org não casa", () => {
    expect(
      aplicar("evt_i1130zb1", "invoice.paid", {
        ...dadosPagos(ORG_PARCIAL, "cus_i1130zb", "sub_i1130zb", "in_i1130zb1"),
        motivo_da_fatura: "subscription_create",
      }).resultado,
    ).toBe("aplicado");
    // Customer de outra organização: sem vínculo, nada gravado.
    expect(aplicar("evt_i1130zb0", "charge.refunded", { customer: "cus_i1130a", invoice_id: "in_i1130zb1", valor_reembolsado_cents: 4900, moeda: "USD" }).resultado).toBe("sem_vinculo");
    const parcial = aplicar("evt_i1130zb2", "charge.refunded", { customer: "cus_i1130zb", invoice_id: "in_i1130zb1", valor_reembolsado_cents: 1000, moeda: "USD" });
    expect(parcial).toMatchObject({ resultado: "aplicado", alarme: "parcialmente_estornado", valor_cents: 1000 });
    expect(sql(`select count(*) from public.billing_payments r join public.billing_payments o on o.id = r.estorna_pagamento_id where o.stripe_invoice_id = 'in_i1130zb1';`)).toBe("0");
    expect(sql(`select resultado || '|' || motivo || '|' || valor_cents from public.billing_stripe_eventos where event_id = 'evt_i1130zb2';`)).toBe("aplicado|parcialmente_estornado|1000");
    expect(sql(`select public.fn_billing_periodo_pago_vigente('${ORG_PARCIAL}'::uuid);`)).toBe("t");
    const disputa = aplicar("evt_i1130zb3", "charge.dispute.created", { customer: "cus_i1130zb", invoice_id: "in_i1130zb1", valor_em_disputa_cents: 3900, moeda: "USD" });
    expect(disputa).toMatchObject({ resultado: "aplicado", alarme: "disputa_aberta", valor_cents: 3900 });
    // O alarme fica no recibo e a reentrega do MESMO evento o devolve: a aplicação refaz o aviso que pode ter se perdido.
    expect(sql(`select alarme from public.billing_stripe_eventos where event_id = 'evt_i1130zb2';`)).toBe("parcialmente_estornado");
    expect(aplicar("evt_i1130zb2", "charge.refunded", { customer: "cus_i1130zb", invoice_id: "in_i1130zb1", valor_reembolsado_cents: 1000, moeda: "USD" })).toEqual({
      resultado: "repetido",
      organization_id: ORG_PARCIAL,
      alarme: "parcialmente_estornado",
    });
    expect(sql(`select count(*) from public.billing_payments where organization_id = '${ORG_PARCIAL}';`)).toBe("1");
    // O pagamento parcialmente reembolsado ainda prova a compra: a renovação segue renovação.
    const renovacao = aplicar("evt_i1130zb4", "invoice.paid", {
      ...dadosPagos(ORG_PARCIAL, "cus_i1130zb", "sub_i1130zb", "in_i1130zb2"),
      periodo_inicio: epoch("now() + interval '29 days'"),
      periodo_fim: epoch("now() + interval '60 days'"),
      motivo_da_fatura: "subscription_cycle",
    });
    expect(renovacao.resultado).toBe("aplicado");
  });

  it("reembolso e disputa ANTES do invoice.paid: sem recibo e pagamento_ainda_nao_gravado; gravado o pagamento, o MESMO evento aplica o estorno", () => {
    const reembolso = { customer: "cus_i1130zd", invoice_id: "in_i1130zd1", valor_reembolsado_cents: 4900, moeda: "USD" };
    const antes = aplicar("evt_i1130zd1", "charge.refunded", reembolso);
    expect(antes).toMatchObject({ resultado: "pagamento_ainda_nao_gravado", organization_id: ORG_REEMBOLSO_ANTES, valor_cents: 4900 });
    expect(sql(`select count(*) from public.billing_stripe_eventos where event_id = 'evt_i1130zd1';`)).toBe("0");
    const disputa = { customer: "cus_i1130zd", invoice_id: "in_i1130zd1", valor_em_disputa_cents: 4900, moeda: "USD" };
    expect(aplicar("evt_i1130zd2", "charge.dispute.created", disputa).resultado).toBe("pagamento_ainda_nao_gravado");
    expect(sql(`select count(*) from public.billing_stripe_eventos where event_id = 'evt_i1130zd2';`)).toBe("0");
    // Disputa encerrada (perdida) antes do pagamento: idem, sem recibo para a Stripe reentregar.
    expect(aplicar("evt_i1130zd6", "charge.dispute.closed", { ...disputa, status_da_disputa: "lost" }).resultado).toBe("pagamento_ainda_nao_gravado");
    expect(sql(`select count(*) from public.billing_stripe_eventos where event_id = 'evt_i1130zd6';`)).toBe("0");
    // Customer que não é nosso: continua sem_vinculo terminal, com recibo.
    expect(aplicar("evt_i1130zd3", "charge.refunded", { ...reembolso, customer: "cus_i1130naoexiste" }).resultado).toBe("sem_vinculo");
    expect(sql(`select resultado from public.billing_stripe_eventos where event_id = 'evt_i1130zd3';`)).toBe("sem_vinculo");
    // Sem fatura: idem.
    expect(aplicar("evt_i1130zd4", "charge.refunded", { customer: "cus_i1130zd", valor_reembolsado_cents: 4900, moeda: "USD" }).resultado).toBe("sem_vinculo");
    expect(sql(`select count(*) from public.billing_payments where organization_id = '${ORG_REEMBOLSO_ANTES}';`)).toBe("0");

    expect(
      aplicar("evt_i1130zd5", "invoice.paid", {
        ...dadosPagos(ORG_REEMBOLSO_ANTES, "cus_i1130zd", "sub_i1130zd", "in_i1130zd1"),
        motivo_da_fatura: "subscription_create",
      }).resultado,
    ).toBe("aplicado");

    // A reentrega do MESMO event_id (não ficou recibo) aplica o estorno total.
    const depois = aplicar("evt_i1130zd1", "charge.refunded", reembolso);
    expect(depois).toMatchObject({ resultado: "aplicado", alarme: "estorno_confirmado", organization_id: ORG_REEMBOLSO_ANTES });
    expect(
      sql(`select r.status from public.billing_payments r join public.billing_payments o on o.id = r.estorna_pagamento_id where o.stripe_invoice_id = 'in_i1130zd1';`),
    ).toBe("REFUNDED");
    expect(sql(`select resultado || '|' || motivo from public.billing_stripe_eventos where event_id = 'evt_i1130zd1';`)).toBe("aplicado|estorno_confirmado");
    expect(aplicar("evt_i1130zd2", "charge.dispute.created", disputa)).toMatchObject({ resultado: "aplicado", alarme: "disputa_aberta" });
  });

  it("primeira fatura abaixo do preço em USD do plano: divergente com alarme, nada gravado", () => {
    const r = aplicar("evt_i1130zc1", "invoice.paid", {
      ...dadosPagos(ORG_COMPRA_BAIXA, "cus_i1130zc", "sub_i1130zc", "in_i1130zc1"),
      valor_cents: PRECO_USD - 1,
      motivo_da_fatura: "subscription_create",
    });
    expect(r.resultado).toBe("divergente");
    expect(r.alarme).toBe("compra_valor_abaixo_do_preco");
    expect(sql(`select count(*) from public.billing_payments where stripe_invoice_id = 'in_i1130zc1';`)).toBe("0");
    expect(sql(`select status from public.billing_contracts where organization_id = '${ORG_COMPRA_BAIXA}';`)).toBe("avaliacao");
  });
});

describe("1130 (D-086): estorno total e disputa perdida da Stripe cortam o plano como o Asaas", () => {
  const ORG_CORTE = "a1130000-0000-4000-8000-0000000000ca";
  const ORG_ANTIGO = "a1130000-0000-4000-8000-0000000000cb";
  const ORG_PERDIDA = "a1130000-0000-4000-8000-0000000000cc";
  const ORG_GANHA = "a1130000-0000-4000-8000-0000000000cd";
  const ORG_VIZINHA = "a1130000-0000-4000-8000-0000000000ce";
  const CICLO = "public.fn_billing_ciclo_de(now())";
  const CICLO_TXT = `to_char(${CICLO}, 'YYYY-MM-DD')`;

  const contrato = (org: string, colunas: string) => sql(`select ${colunas} from public.billing_contracts where organization_id = '${org}';`);
  const estornos = (invoice: string) =>
    sql(`select count(*) from public.billing_payments r join public.billing_payments o on o.id = r.estorna_pagamento_id where o.stripe_invoice_id = '${invoice}';`);
  const cortesDeTokens = (org: string) =>
    sql(`select count(*) from public.billing_token_ledger where organization_id = '${org}' and chave like 'ajuste:estorno-plano:' || ${CICLO_TXT} || ':%';`);

  /** Compra pela Stripe aplicada e o plano do mês concedido (o corte só zera tokens já concedidos). */
  function comprar(org: string, customer: string, sub: string, invoice: string): void {
    expect(aplicar(`evt_${invoice.slice(3)}p`, "invoice.paid", { ...dadosPagos(org, customer, sub, invoice), motivo_da_fatura: "subscription_create" }).resultado).toBe("aplicado");
    sql(`update public.billing_contracts set current_period_start = ${CICLO}::timestamp at time zone 'America/Sao_Paulo'
          where organization_id = '${org}' and current_period_start > ${CICLO}::timestamp at time zone 'America/Sao_Paulo';`);
    sql(`select public.fn_billing_saldo_da_carteira('${org}'::uuid);`);
  }

  beforeAll(() => {
    prepararOrg(ORG_CORTE, "cus_i1130ca");
    prepararOrg(ORG_ANTIGO, "cus_i1130cb");
    prepararOrg(ORG_PERDIDA, "cus_i1130cc");
    prepararOrg(ORG_GANHA, "cus_i1130cd");
    prepararOrg(ORG_VIZINHA, "cus_i1130ce");
    comprar(ORG_VIZINHA, "cus_i1130ce", "sub_i1130ce", "in_i1130ce1");
  });

  it("estorno total do pagamento vigente: cancela o contrato, zera os tokens do plano e grava o pedido de cancelamento na Stripe", () => {
    comprar(ORG_CORTE, "cus_i1130ca", "sub_i1130ca", "in_i1130ca1");
    expect(sql(`select creditado > 0 from public.billing_token_wallets where organization_id = '${ORG_CORTE}' and fonte = 'plano' and ciclo = ${CICLO};`)).toBe("t");

    const r = aplicar("evt_i1130ca2", "charge.refunded", { customer: "cus_i1130ca", invoice_id: "in_i1130ca1", valor_reembolsado_cents: 4900, moeda: "USD" });
    expect(r).toMatchObject({
      resultado: "aplicado",
      organization_id: ORG_CORTE,
      alarme: "estorno_confirmado",
      corte: "estorno_cortou_acesso",
      cancelar_assinatura: "sub_i1130ca",
    });
    expect(contrato(ORG_CORTE, "status || '|' || cancel_at_period_end || '|' || (current_period_end <= now()) || '|' || (bloqueio_a_partir_de <= now())")).toBe(
      "cancelada|true|true|true",
    );
    expect(contrato(ORG_CORTE, "(stripe_cancelamento_pedido_em is not null) || '|' || (stripe_assinatura_encerrada_em is null)")).toBe("true|true");
    expect(sql(`select count(*) > 0 from public.billing_contract_eventos where organization_id = '${ORG_CORTE}' and tipo = 'estado' and para = 'cancelada' and motivo = 'estorno_stripe';`)).toBe("t");
    expect(sql(`select creditado - consumido from public.billing_token_wallets where organization_id = '${ORG_CORTE}' and fonte = 'plano' and ciclo = ${CICLO};`)).toBe("0");
    expect(cortesDeTokens(ORG_CORTE)).toBe("1");
    expect(sql(`select resultado || '|' || motivo from public.billing_stripe_eventos where event_id = 'evt_i1130ca2';`)).toBe("aplicado|estorno_confirmado");
  });

  it("evento repetido não corta duas vezes; a reentrega do MESMO evento devolve o pedido pendente para a aplicação tentar de novo", () => {
    const fimAntes = contrato(ORG_CORTE, "current_period_end::text");
    const reentrega = aplicar("evt_i1130ca2", "charge.refunded", { customer: "cus_i1130ca", invoice_id: "in_i1130ca1", valor_reembolsado_cents: 4900, moeda: "USD" });
    expect(reentrega).toMatchObject({ resultado: "repetido", cancelar_assinatura: "sub_i1130ca" });
    // Outro evento do mesmo pagamento (reembolso de novo, ou a disputa perdida depois): sem segunda linha nem segundo corte.
    const outro = aplicar("evt_i1130ca3", "charge.refunded", { customer: "cus_i1130ca", invoice_id: "in_i1130ca1", valor_reembolsado_cents: 4900, moeda: "USD" });
    expect(outro.resultado).toBe("ja_aplicado");
    expect(outro.cancelar_assinatura ?? null).toBeNull();
    const perdida = aplicar("evt_i1130ca4", "charge.dispute.closed", { customer: "cus_i1130ca", invoice_id: "in_i1130ca1", valor_em_disputa_cents: 4900, status_da_disputa: "lost", moeda: "USD" });
    expect(perdida.resultado).toBe("ja_aplicado");
    expect(estornos("in_i1130ca1")).toBe("1");
    expect(cortesDeTokens(ORG_CORTE)).toBe("1");
    expect(contrato(ORG_CORTE, "current_period_end::text")).toBe(fimAntes);
    expect(sql(`select count(*) from public.billing_contract_eventos where organization_id = '${ORG_CORTE}' and tipo = 'estado' and motivo = 'estorno_stripe';`)).toBe("1");
  });

  it("a Stripe confirma o cancelamento (subscription.deleted): o pedido deixa de estar pendente; outra assinatura limpa o pedido", () => {
    expect(aplicar("evt_i1130ca5", "customer.subscription.deleted", dadosPagos(ORG_CORTE, "cus_i1130ca", "sub_i1130ca", "in_x")).resultado).toBe("aplicado");
    expect(aplicar("evt_i1130ca2", "charge.refunded", { customer: "cus_i1130ca", invoice_id: "in_i1130ca1", valor_reembolsado_cents: 4900, moeda: "USD" })).toEqual({
      resultado: "repetido",
      organization_id: ORG_CORTE,
      alarme: "estorno_confirmado",
    });
    expect(
      aplicar("evt_i1130ca6", "checkout.session.completed", { ...dadosPagos(ORG_CORTE, "cus_i1130ca", "sub_i1130ca2", "in_x"), status_assinatura: "active" }).resultado,
    ).toBe("aplicado");
    expect(contrato(ORG_CORTE, "stripe_subscription_id || '|' || (stripe_cancelamento_pedido_em is null)")).toBe("sub_i1130ca2|true");
  });

  it("estorno de um pagamento antigo, de um ciclo já vencido: não corta nem pede cancelamento", () => {
    expect(
      aplicar("evt_i1130cb1", "invoice.paid", {
        ...dadosPagos(ORG_ANTIGO, "cus_i1130cb", "sub_i1130cb", "in_i1130cb1"),
        periodo_inicio: epoch("now() - interval '40 days'"),
        periodo_fim: epoch("now() - interval '10 days'"),
        motivo_da_fatura: "subscription_create",
      }).resultado,
    ).toBe("aplicado");
    expect(
      aplicar("evt_i1130cb2", "invoice.paid", { ...dadosPagos(ORG_ANTIGO, "cus_i1130cb", "sub_i1130cb", "in_i1130cb2"), motivo_da_fatura: "subscription_cycle" }).resultado,
    ).toBe("aplicado");
    const antes = contrato(ORG_ANTIGO, "status || '|' || current_period_end::text || '|' || cancel_at_period_end");
    expect(antes.startsWith("ativa|")).toBe(true);

    const r = aplicar("evt_i1130cb3", "charge.refunded", { customer: "cus_i1130cb", invoice_id: "in_i1130cb1", valor_reembolsado_cents: 4900, moeda: "USD" });
    expect(r).toMatchObject({ resultado: "aplicado", alarme: "estorno_confirmado", corte: "estorno_de_periodo_antigo" });
    expect(r.cancelar_assinatura ?? null).toBeNull();
    expect(estornos("in_i1130cb1")).toBe("1");
    expect(contrato(ORG_ANTIGO, "status || '|' || current_period_end::text || '|' || cancel_at_period_end")).toBe(antes);
    expect(contrato(ORG_ANTIGO, "stripe_cancelamento_pedido_em is null")).toBe("t");
  });

  it("disputa perdida é estorno total: linha REFUNDED, o mesmo corte e o pedido de cancelamento; o reembolso depois não duplica", () => {
    comprar(ORG_PERDIDA, "cus_i1130cc", "sub_i1130cc", "in_i1130cc1");
    const r = aplicar("evt_i1130cc2", "charge.dispute.closed", {
      customer: "cus_i1130cc",
      invoice_id: "in_i1130cc1",
      valor_em_disputa_cents: 4900,
      status_da_disputa: "lost",
      moeda: "USD",
    });
    expect(r).toMatchObject({
      resultado: "aplicado",
      organization_id: ORG_PERDIDA,
      alarme: "disputa_perdida",
      valor_cents: 4900,
      corte: "estorno_cortou_acesso",
      cancelar_assinatura: "sub_i1130cc",
    });
    expect(
      sql(`select r.status || '|' || r.gross_cents || '|' || r.nota from public.billing_payments r
             join public.billing_payments o on o.id = r.estorna_pagamento_id where o.stripe_invoice_id = 'in_i1130cc1';`),
    ).toBe("REFUNDED|4900|Stripe: disputa perdida");
    expect(contrato(ORG_PERDIDA, "status || '|' || (stripe_cancelamento_pedido_em is not null)")).toBe("cancelada|true");
    expect(cortesDeTokens(ORG_PERDIDA)).toBe("1");
    expect(aplicar("evt_i1130cc3", "charge.refunded", { customer: "cus_i1130cc", invoice_id: "in_i1130cc1", valor_reembolsado_cents: 4900, moeda: "USD" }).resultado).toBe(
      "ja_aplicado",
    );
    expect(estornos("in_i1130cc1")).toBe("1");
    expect(cortesDeTokens(ORG_PERDIDA)).toBe("1");
  });

  it("disputa ganha: só o recibo e o alarme informativo, nada cortado", () => {
    comprar(ORG_GANHA, "cus_i1130cd", "sub_i1130cd", "in_i1130cd1");
    const antes = contrato(ORG_GANHA, "status || '|' || current_period_end::text");
    const r = aplicar("evt_i1130cd2", "charge.dispute.closed", {
      customer: "cus_i1130cd",
      invoice_id: "in_i1130cd1",
      valor_em_disputa_cents: 4900,
      status_da_disputa: "won",
      moeda: "USD",
    });
    expect(r).toMatchObject({ resultado: "aplicado", alarme: "disputa_ganha" });
    expect(r.corte ?? null).toBeNull();
    expect(r.cancelar_assinatura ?? null).toBeNull();
    expect(estornos("in_i1130cd1")).toBe("0");
    expect(contrato(ORG_GANHA, "status || '|' || current_period_end::text")).toBe(antes);
    expect(contrato(ORG_GANHA, "stripe_cancelamento_pedido_em is null")).toBe("t");
    expect(cortesDeTokens(ORG_GANHA)).toBe("0");
    expect(sql(`select resultado || '|' || motivo from public.billing_stripe_eventos where event_id = 'evt_i1130cd2';`)).toBe("aplicado|disputa_ganha");
  });

  it("outra organização não é tocada: o corte de uma não mexe na vizinha, e o customer de uma não estorna a fatura da outra", () => {
    const vizinha = () =>
      contrato(ORG_VIZINHA, "status || '|' || current_period_end::text || '|' || (stripe_cancelamento_pedido_em is null)") +
      "|" +
      cortesDeTokens(ORG_VIZINHA);
    const antes = vizinha();
    expect(antes.startsWith("ativa|")).toBe(true);
    // O customer de ORG_CORTE com a fatura da vizinha: sem vínculo, nada gravado.
    expect(aplicar("evt_i1130ce2", "charge.refunded", { customer: "cus_i1130ca", invoice_id: "in_i1130ce1", valor_reembolsado_cents: 4900, moeda: "USD" }).resultado).toBe(
      "sem_vinculo",
    );
    expect(
      aplicar("evt_i1130ce3", "charge.dispute.closed", { customer: "cus_i1130cc", invoice_id: "in_i1130ce1", valor_em_disputa_cents: 4900, status_da_disputa: "lost", moeda: "USD" })
        .resultado,
    ).toBe("sem_vinculo");
    expect(estornos("in_i1130ce1")).toBe("0");
    expect(vizinha()).toBe(antes);
  });
});

describe("1130 (8ª rodada): o pedido de cancelamento da Stripe — falha do corte, origem, novo pagamento e conciliação", () => {
  const ORG_FALHA = "a1130000-0000-4000-8000-0000000000d1";
  const ORG_REPAGA = "a1130000-0000-4000-8000-0000000000d2";
  const ORG_CONC = "a1130000-0000-4000-8000-0000000000d3";
  const ORG_SEM_PEDIDO = "a1130000-0000-4000-8000-0000000000d5";
  const ORG_DIV = "a1130000-0000-4000-8000-0000000000d6";
  const CICLO = "public.fn_billing_ciclo_de(now())";

  const contrato = (org: string, colunas: string) => sql(`select ${colunas} from public.billing_contracts where organization_id = '${org}';`);
  const reembolso = (customer: string, invoice: string) => ({ customer, invoice_id: invoice, valor_reembolsado_cents: 4900, moeda: "USD" });
  const pendentes = () =>
    sql(`select coalesce(string_agg(t.organization_id::text || '=' || t.stripe_subscription_id, ',' order by t.n), '')
           from public.fn_billing_stripe_cancelamentos_pendentes('teste', 1000) with ordinality as t(organization_id, stripe_subscription_id, n);`);

  function comprar(org: string, customer: string, sub: string, invoice: string): void {
    expect(aplicar(`evt_${invoice.slice(3)}p`, "invoice.paid", { ...dadosPagos(org, customer, sub, invoice), motivo_da_fatura: "subscription_create" }).resultado).toBe("aplicado");
    sql(`update public.billing_contracts set current_period_start = ${CICLO}::timestamp at time zone 'America/Sao_Paulo'
          where organization_id = '${org}' and current_period_start > ${CICLO}::timestamp at time zone 'America/Sao_Paulo';`);
  }

  beforeAll(() => {
    prepararOrg(ORG_FALHA, "cus_i1130d1");
    prepararOrg(ORG_REPAGA, "cus_i1130d2");
    prepararOrg(ORG_CONC, "cus_i1130d3");
    prepararOrg(ORG_SEM_PEDIDO, "cus_i1130d5");
    prepararOrg(ORG_DIV, "cus_i1130d6");
  });

  it("o corte falha: o estorno fica, o corte é estorno_corte_falhou e o cancelamento da assinatura ainda é pedido", () => {
    comprar(ORG_FALHA, "cus_i1130d1", "sub_i1130d1", "in_i1130d11");
    sql(`
      create or replace function public.i1130_falha_no_corte() returns trigger language plpgsql as $$
      begin
        raise exception 'falha simulada no corte';
      end;
      $$;
      create trigger i1130_falha_no_corte before update on public.billing_contracts
        for each row when (new.status = 'cancelada' and new.organization_id = '${ORG_FALHA}')
        execute function public.i1130_falha_no_corte();
    `);
    try {
      const r = aplicar("evt_i1130d12", "charge.refunded", reembolso("cus_i1130d1", "in_i1130d11"));
      expect(r).toMatchObject({
        resultado: "aplicado",
        organization_id: ORG_FALHA,
        alarme: "estorno_confirmado",
        corte: "estorno_corte_falhou",
        cancelar_assinatura: "sub_i1130d1",
      });
      expect(sql(`select count(*) from public.billing_payments where organization_id = '${ORG_FALHA}' and status = 'REFUNDED';`)).toBe("1");
      // O contrato continua como estava (o corte falhou), mas o pedido e a origem estão gravados.
      expect(contrato(ORG_FALHA, "status || '|' || (stripe_cancelamento_pedido_em is not null) || '|' || stripe_cancelamento_evento_id")).toBe(
        "ativa|true|evt_i1130d12",
      );
      // A reentrega do mesmo evento devolve o pedido de novo.
      expect(aplicar("evt_i1130d12", "charge.refunded", reembolso("cus_i1130d1", "in_i1130d11"))).toMatchObject({
        resultado: "repetido",
        organization_id: ORG_FALHA,
        cancelar_assinatura: "sub_i1130d1",
      });
    } finally {
      sql(`drop trigger if exists i1130_falha_no_corte on public.billing_contracts; drop function if exists public.i1130_falha_no_corte();`);
    }
  });

  it("reentrega de OUTRO evento não cancela; invoice.paid novo da mesma assinatura limpa o pedido e a reentrega da origem deixa de cancelar", () => {
    comprar(ORG_REPAGA, "cus_i1130d2", "sub_i1130d2", "in_i1130d21");
    const corte = aplicar("evt_i1130d22", "charge.refunded", reembolso("cus_i1130d2", "in_i1130d21"));
    expect(corte).toMatchObject({ corte: "estorno_cortou_acesso", cancelar_assinatura: "sub_i1130d2" });
    expect(contrato(ORG_REPAGA, "status || '|' || stripe_cancelamento_evento_id")).toBe("cancelada|evt_i1130d22");

    // A disputa perdida do mesmo pagamento chega depois (ja_aplicado) e é reentregue: não é a origem, não cancela.
    const disputa = { customer: "cus_i1130d2", invoice_id: "in_i1130d21", valor_em_disputa_cents: 4900, status_da_disputa: "lost", moeda: "USD" };
    expect(aplicar("evt_i1130d23", "charge.dispute.closed", disputa).resultado).toBe("ja_aplicado");
    const outra = aplicar("evt_i1130d23", "charge.dispute.closed", disputa);
    expect(outra).toMatchObject({ resultado: "repetido", organization_id: ORG_REPAGA });
    expect(outra.cancelar_assinatura ?? null).toBeNull();
    // A reentrega do invoice.paid original (outro tipo) também não.
    expect(aplicar("evt_i1130d21p", "invoice.paid", dadosPagos(ORG_REPAGA, "cus_i1130d2", "sub_i1130d2", "in_i1130d21")).cancelar_assinatura ?? null).toBeNull();

    // O cliente paga de novo a MESMA assinatura antes de o cancelamento sair: o pedido some.
    expect(
      aplicar("evt_i1130d24", "invoice.paid", { ...dadosPagos(ORG_REPAGA, "cus_i1130d2", "sub_i1130d2", "in_i1130d24"), motivo_da_fatura: "subscription_cycle" }).resultado,
    ).toBe("aplicado");
    expect(contrato(ORG_REPAGA, "status || '|' || (stripe_cancelamento_pedido_em is null) || '|' || (stripe_cancelamento_evento_id is null)")).toBe("ativa|true|true");
    // Agora nem a reentrega da origem cancela a assinatura recém-paga.
    const origem = aplicar("evt_i1130d22", "charge.refunded", reembolso("cus_i1130d2", "in_i1130d21"));
    expect(origem).toMatchObject({ resultado: "repetido", organization_id: ORG_REPAGA });
    expect(origem.cancelar_assinatura ?? null).toBeNull();
    expect(pendentes()).not.toContain(ORG_REPAGA);
  });

  it("conciliação: lista o cancelado com pedido pendente, fecha só a assinatura do contrato, ignora quem não tem pedido e não toca outra organização", () => {
    comprar(ORG_CONC, "cus_i1130d3", "sub_i1130d3", "in_i1130d31");
    expect(aplicar("evt_i1130d32", "charge.refunded", reembolso("cus_i1130d3", "in_i1130d31")).cancelar_assinatura).toBe("sub_i1130d3");
    // Cancelado sem pedido (cancelado por outro caminho): nunca entra.
    comprar(ORG_SEM_PEDIDO, "cus_i1130d5", "sub_i1130d5", "in_i1130d51");
    sql(`update public.billing_contracts set status = 'cancelada' where organization_id = '${ORG_SEM_PEDIDO}';`);

    expect(pendentes()).toContain(`${ORG_CONC}=sub_i1130d3`);
    expect(pendentes()).not.toContain(ORG_SEM_PEDIDO);
    // Outro modo da chave: o customer é de teste, não aparece em produção.
    expect(sql(`select count(*) from public.fn_billing_stripe_cancelamentos_pendentes('producao', 1000) where organization_id = '${ORG_CONC}';`)).toBe("0");

    const semPedidoAntes = contrato(ORG_SEM_PEDIDO, "status || '|' || cancel_at_period_end || '|' || coalesce(stripe_assinatura_encerrada_em::text, '-')");
    // A assinatura de uma organização com a organização de outra: não confere, nada muda.
    expect(sql(`select public.fn_billing_stripe_marcar_cancelamento_feito('${ORG_SEM_PEDIDO}', 'sub_i1130d3');`)).toBe("nao_confere");
    expect(sql(`select public.fn_billing_stripe_marcar_cancelamento_feito('${ORG_SEM_PEDIDO}', 'sub_i1130d5');`)).toBe("sem_pedido");
    expect(contrato(ORG_SEM_PEDIDO, "status || '|' || cancel_at_period_end || '|' || coalesce(stripe_assinatura_encerrada_em::text, '-')")).toBe(semPedidoAntes);
    expect(contrato(ORG_CONC, "stripe_assinatura_encerrada_em is null")).toBe("t");

    expect(sql(`select public.fn_billing_stripe_marcar_cancelamento_feito('${ORG_CONC}', 'sub_i1130d3');`)).toBe("marcado");
    expect(contrato(ORG_CONC, "(stripe_assinatura_encerrada_em is not null) || '|' || cancel_at_period_end")).toBe("true|true");
    expect(pendentes()).not.toContain(ORG_CONC);
    expect(sql(`select public.fn_billing_stripe_marcar_cancelamento_feito('${ORG_CONC}', 'sub_i1130d3');`)).toBe("ja_encerrada");
    // Fechado o pedido, a reentrega da origem não pede mais nada.
    expect(aplicar("evt_i1130d32", "charge.refunded", reembolso("cus_i1130d3", "in_i1130d31")).cancelar_assinatura ?? null).toBeNull();
  });

  it("reembolso e disputa de fatura cujo invoice.paid saiu divergente: fim (ignorado, fatura_nao_aplicada), sem pedir reentrega", () => {
    const div = aplicar("evt_i1130d61", "invoice.paid", {
      ...dadosPagos(ORG_DIV, "cus_i1130d6", "sub_i1130d6", "in_i1130d61"),
      ciclo: "weekly",
      motivo_da_fatura: "subscription_create",
    });
    expect(div).toMatchObject({ resultado: "divergente", alarme: "plano_ou_ciclo_desconhecido" });
    expect(sql(`select stripe_invoice_id from public.billing_stripe_eventos where event_id = 'evt_i1130d61';`)).toBe("in_i1130d61");

    const r = aplicar("evt_i1130d62", "charge.refunded", { ...reembolso("cus_i1130d6", "in_i1130d61"), valor_reembolsado_cents: 100 });
    expect(r).toMatchObject({ resultado: "ignorado", organization_id: ORG_DIV, motivo: "fatura_nao_aplicada", valor_cents: 100 });
    expect(sql(`select resultado || '|' || motivo || '|' || organization_id from public.billing_stripe_eventos where event_id = 'evt_i1130d62';`)).toBe(
      `ignorado|fatura_nao_aplicada|${ORG_DIV}`,
    );
    expect(aplicar("evt_i1130d62", "charge.refunded", reembolso("cus_i1130d6", "in_i1130d61"))).toMatchObject({ resultado: "repetido", organization_id: ORG_DIV });
    // invoice.paid IGNORADO (assinatura já encerrada na Stripe): a disputa perdida dessa fatura também é fim.
    expect(
      aplicar("evt_i1130d65", "invoice.paid", {
        ...dadosPagos(ORG_DIV, "cus_i1130d6", "sub_i1130d6b", "in_i1130d65"),
        status_assinatura: "canceled",
        motivo_da_fatura: "subscription_create",
      }),
    ).toMatchObject({ resultado: "ignorado", motivo: "assinatura_encerrada_na_stripe" });
    expect(
      aplicar("evt_i1130d63", "charge.dispute.closed", { customer: "cus_i1130d6", invoice_id: "in_i1130d65", valor_em_disputa_cents: 4900, status_da_disputa: "lost", moeda: "USD" }),
    ).toMatchObject({ resultado: "ignorado", organization_id: ORG_DIV, motivo: "fatura_nao_aplicada" });
    expect(sql(`select count(*) from public.billing_payments where organization_id = '${ORG_DIV}';`)).toBe("0");
    // Fatura que ainda não teve invoice.paid nenhum continua pedindo a reentrega.
    expect(aplicar("evt_i1130d64", "charge.refunded", reembolso("cus_i1130d6", "in_i1130d6x")).resultado).toBe("pagamento_ainda_nao_gravado");
  });

  // ── 9ª rodada ──
  const ORG_ENCURTA = "a1130000-0000-4000-8000-0000000000d7";
  const ORG_SEM_CONTRATO = "a1130000-0000-4000-8000-0000000000d8";
  const tentativas = (org: string) =>
    contrato(org, "stripe_cancelamento_tentativas || '|' || (stripe_cancelamento_ultima_tentativa_em is not null)");

  it("pendentes alcança o contrato ATIVO com pedido: o corte que falhou e o período encurtado", () => {
    // ORG_FALHA (o corte falhou acima) segue ativa com o pedido.
    expect(contrato(ORG_FALHA, "status")).toBe("ativa");
    expect(pendentes()).toContain(`${ORG_FALHA}=sub_i1130d1`);

    prepararOrg(ORG_ENCURTA, "cus_i1130d7");
    comprar(ORG_ENCURTA, "cus_i1130d7", "sub_i1130d7", "in_i1130d71");
    expect(
      aplicar("evt_i1130d72", "invoice.paid", {
        ...dadosPagos(ORG_ENCURTA, "cus_i1130d7", "sub_i1130d7", "in_i1130d72"),
        periodo_inicio: epoch("now() + interval '30 days'"),
        periodo_fim: epoch("now() + interval '60 days'"),
        motivo_da_fatura: "subscription_cycle",
      }).resultado,
    ).toBe("aplicado");
    const r = aplicar("evt_i1130d73", "charge.refunded", reembolso("cus_i1130d7", "in_i1130d72"));
    expect(r).toMatchObject({ corte: "estorno_encurtou_periodo", cancelar_assinatura: "sub_i1130d7" });
    expect(contrato(ORG_ENCURTA, "status")).toBe("ativa");
    expect(pendentes()).toContain(`${ORG_ENCURTA}=sub_i1130d7`);
  });

  it("falha da conciliação: conta, data a tentativa e manda o contrato para o fim da fila; pedido novo ou limpo zera", () => {
    expect(tentativas(ORG_FALHA)).toBe("0|false");
    expect(sql(`select public.fn_billing_stripe_registrar_falha_de_cancelamento('${ORG_FALHA}', 'sub_i1130d1');`)).toBe("1");
    expect(sql(`select public.fn_billing_stripe_registrar_falha_de_cancelamento('${ORG_FALHA}', 'sub_i1130d1');`)).toBe("2");
    expect(tentativas(ORG_FALHA)).toBe("2|true");
    // Assinatura de outra organização, ou contrato sem pedido: nada muda.
    expect(sql(`select public.fn_billing_stripe_registrar_falha_de_cancelamento('${ORG_FALHA}', 'sub_i1130d7');`)).toBe("0");
    expect(sql(`select public.fn_billing_stripe_registrar_falha_de_cancelamento('${ORG_SEM_PEDIDO}', 'sub_i1130d5');`)).toBe("0");
    expect(tentativas(ORG_SEM_PEDIDO)).toBe("0|false");
    expect(tentativas(ORG_ENCURTA)).toBe("0|false");

    // Quem nunca falhou vem antes de quem já falhou (a assinatura que não se lê não trava a fila).
    const fila = pendentes().split(",").map((l) => l.split("=")[0]);
    expect(fila.indexOf(ORG_ENCURTA)).toBeGreaterThanOrEqual(0);
    expect(fila.indexOf(ORG_ENCURTA)).toBeLessThan(fila.indexOf(ORG_FALHA));

    // O cliente paga de novo: o pedido e as tentativas somem.
    expect(
      aplicar("evt_i1130d14", "invoice.paid", { ...dadosPagos(ORG_FALHA, "cus_i1130d1", "sub_i1130d1", "in_i1130d14"), motivo_da_fatura: "subscription_cycle" }).resultado,
    ).toBe("aplicado");
    expect(tentativas(ORG_FALHA)).toBe("0|false");
    expect(pendentes()).not.toContain(ORG_FALHA);
  });

  it("reembolso de fatura cujo invoice.paid ficou sem_vinculo mantendo a organização (sem contrato): fim, fatura_nao_aplicada", () => {
    prepararOrg(ORG_SEM_CONTRATO, "cus_i1130d8");
    sql(`delete from public.billing_contracts where organization_id = '${ORG_SEM_CONTRATO}';`);
    expect(
      aplicar("evt_i1130d81", "invoice.paid", { ...dadosPagos(ORG_SEM_CONTRATO, "cus_i1130d8", "sub_i1130d8", "in_i1130d81"), motivo_da_fatura: "subscription_create" }),
    ).toMatchObject({ resultado: "sem_vinculo", organization_id: ORG_SEM_CONTRATO });
    const r = aplicar("evt_i1130d82", "charge.refunded", reembolso("cus_i1130d8", "in_i1130d81"));
    expect(r).toMatchObject({ resultado: "ignorado", organization_id: ORG_SEM_CONTRATO, motivo: "fatura_nao_aplicada" });
  });

  // ── 10ª rodada ──
  const ORG_AVULSA = "a1130000-0000-4000-8000-0000000000d9";

  it("reembolso de fatura cujo invoice.paid ficou sem_vinculo SEM organização (avulsa ou customer divergente): fim, fatura_nao_aplicada", () => {
    prepararOrg(ORG_AVULSA, "cus_i1130d9");
    // Fatura avulsa do painel: sem assinatura nem metadata, o webhook manda só a fatura (sem customer nem organização).
    expect(
      aplicar("evt_i1130d91", "invoice.paid", { invoice_id: "in_i1130d91", valor_cents: 4900, moeda: "USD" }),
    ).toMatchObject({ resultado: "sem_vinculo", organization_id: null });
    expect(sql(`select resultado || '|' || coalesce(organization_id::text, '-') || '|' || stripe_invoice_id from public.billing_stripe_eventos where event_id = 'evt_i1130d91';`)).toBe(
      "sem_vinculo|-|in_i1130d91",
    );
    const r = aplicar("evt_i1130d92", "charge.refunded", reembolso("cus_i1130d9", "in_i1130d91"));
    expect(r).toMatchObject({ resultado: "ignorado", organization_id: ORG_AVULSA, motivo: "fatura_nao_aplicada" });
    expect(sql(`select resultado || '|' || motivo || '|' || organization_id from public.billing_stripe_eventos where event_id = 'evt_i1130d92';`)).toBe(
      `ignorado|fatura_nao_aplicada|${ORG_AVULSA}`,
    );

    // Customer divergente: o webhook manda a organização do metadata e nenhum customer.
    expect(
      aplicar("evt_i1130d93", "invoice.paid", {
        ...dadosPagos(ORG_AVULSA, "cus_i1130d9", "sub_i1130d9", "in_i1130d93"),
        customer: undefined,
        motivo_da_fatura: "subscription_create",
      }),
    ).toMatchObject({ resultado: "sem_vinculo", organization_id: null });
    expect(
      aplicar("evt_i1130d94", "charge.dispute.closed", { customer: "cus_i1130d9", invoice_id: "in_i1130d93", valor_em_disputa_cents: 4900, status_da_disputa: "lost", moeda: "USD" }),
    ).toMatchObject({ resultado: "ignorado", organization_id: ORG_AVULSA, motivo: "fatura_nao_aplicada" });
    expect(sql(`select count(*) from public.billing_payments where organization_id = '${ORG_AVULSA}';`)).toBe("0");
    // Fatura sem invoice.paid nenhum continua pedindo a reentrega.
    expect(aplicar("evt_i1130d95", "charge.refunded", reembolso("cus_i1130d9", "in_i1130d9x")).resultado).toBe("pagamento_ainda_nao_gravado");
  });
});

describe("1190: cupom da Stripe (promotion code da conta da plataforma)", () => {
  const PRECO_USD = 4900;
  const ORG_CUPOM = "a1130000-0000-4000-8000-0000000000f1";
  const ORG_CUPOM_ERRADO = "a1130000-0000-4000-8000-0000000000f2";
  const ORG_CUPOM_100 = "a1130000-0000-4000-8000-0000000000f3";
  const ORG_CUPOM_RENOVA = "a1130000-0000-4000-8000-0000000000f4";
  let precoAnterior = "";

  beforeAll(() => {
    precoAnterior = sql(`select coalesce(price_monthly_usd_cents::text, 'null') from public.billing_plans where id = '${plano()}';`);
    sql(`update public.billing_plans set price_monthly_usd_cents = ${PRECO_USD} where id = '${plano()}';`);
    prepararOrg(ORG_CUPOM, "cus_i1190a");
    prepararOrg(ORG_CUPOM_ERRADO, "cus_i1190b");
    prepararOrg(ORG_CUPOM_100, "cus_i1190c");
    prepararOrg(ORG_CUPOM_RENOVA, "cus_i1190d");
  });
  afterAll(() => {
    sql(`update public.billing_plans set price_monthly_usd_cents = ${precoAnterior} where id = '${plano()}';`);
  });

  const compra = (org: string, customer: string, sub: string, invoice: string, extra: Record<string, unknown>) => ({
    ...dadosPagos(org, customer, sub, invoice),
    motivo_da_fatura: "subscription_create",
    ...extra,
  });

  it("primeira fatura com cupom de 95% que fecha a conta: aplicada, grava o valor pago e o desconto na nota", () => {
    const r = aplicar(
      "evt_i1190a1",
      "invoice.paid",
      compra(ORG_CUPOM, "cus_i1190a", "sub_i1190a", "in_i1190a1", { valor_cents: 245, valor_bruto_cents: 4900, desconto_cents: 4655 }),
    );
    expect(r.resultado).toBe("aplicado");
    expect(r.alarme ?? null).toBeNull();
    expect(sql(`select gross_cents || '|' || currency || '|' || nota from public.billing_payments where stripe_invoice_id = 'in_i1190a1';`)).toBe(
      "245|USD|Stripe: assinatura (cupom: desconto de 4655 sobre 4900 centavos de dólar)",
    );
    expect(sql(`select status from public.billing_contracts where organization_id = '${ORG_CUPOM}';`)).toBe("ativa");
  });

  it("desconto que não fecha a conta (crédito, valor inventado) ou ausente: continua compra_valor_abaixo_do_preco, nada gravado", () => {
    const casos: Array<Record<string, unknown>> = [
      { valor_cents: 245, valor_bruto_cents: 4900, desconto_cents: 1000 },
      { valor_cents: 245, valor_bruto_cents: 4900 },
      { valor_cents: 245, valor_bruto_cents: 4900, desconto_cents: -4655 },
      { valor_cents: 245, valor_bruto_cents: 200, desconto_cents: -45 },
      { valor_cents: 245, valor_bruto_cents: "x", desconto_cents: 4655 },
    ];
    casos.forEach((extra, i) => {
      const r = aplicar(`evt_i1190b${i}`, "invoice.paid", compra(ORG_CUPOM_ERRADO, "cus_i1190b", "sub_i1190b", `in_i1190b${i}`, extra));
      expect(r.resultado, JSON.stringify(extra)).toBe("divergente");
      expect(r.alarme, JSON.stringify(extra)).toBe("compra_valor_abaixo_do_preco");
    });
    // Zerada de ciclo que cai na régua de compra (sem compra aplicada): o piso vale para o bruto também.
    const ciclo = aplicar(
      "evt_i1190b9",
      "invoice.paid",
      compra(ORG_CUPOM_ERRADO, "cus_i1190b", "sub_i1190b", "in_i1190b9", {
        valor_cents: 0,
        valor_bruto_cents: 100,
        desconto_cents: 100,
        motivo_da_fatura: "subscription_cycle",
      }),
    );
    expect(ciclo.resultado).toBe("divergente");
    expect(ciclo.alarme).toBe("compra_valor_abaixo_do_preco");
    expect(sql(`select count(*) from public.billing_payments where organization_id = '${ORG_CUPOM_ERRADO}';`)).toBe("0");
    expect(sql(`select status from public.billing_contracts where organization_id = '${ORG_CUPOM_ERRADO}';`)).toBe("avaliacao");
  });

  it("cupom de 100%: zerada só concede com o desconto provando o zero, bruto no preço e moeda USD", () => {
    const base = (invoice: string, extra: Record<string, unknown>) => compra(ORG_CUPOM_100, "cus_i1190c", "sub_i1190c", invoice, extra);
    // Zerada sem desconto, ou com desconto que não fecha: fatura_sem_valor_em_usd.
    expect(aplicar("evt_i1190c1", "invoice.paid", base("in_i1190c1", { valor_cents: 0 })).alarme).toBe("fatura_sem_valor_em_usd");
    expect(aplicar("evt_i1190c2", "invoice.paid", base("in_i1190c2", { valor_cents: 0, valor_bruto_cents: 4900, desconto_cents: 100 })).alarme).toBe(
      "fatura_sem_valor_em_usd",
    );
    // Em outra moeda, mesmo com o desconto certo.
    expect(
      aplicar("evt_i1190c3", "invoice.paid", base("in_i1190c3", { valor_cents: 0, valor_bruto_cents: 4900, desconto_cents: 4900, moeda: "EUR" })).alarme,
    ).toBe("fatura_sem_valor_em_usd");
    // Bruto abaixo do preço: o piso da compra vale para o bruto.
    expect(aplicar("evt_i1190c4", "invoice.paid", base("in_i1190c4", { valor_cents: 0, valor_bruto_cents: 100, desconto_cents: 100 })).alarme).toBe(
      "compra_valor_abaixo_do_preco",
    );
    expect(sql(`select count(*) from public.billing_payments where organization_id = '${ORG_CUPOM_100}';`)).toBe("0");

    const r = aplicar("evt_i1190c5", "invoice.paid", base("in_i1190c5", { valor_cents: 0, valor_bruto_cents: 4900, desconto_cents: 4900 }));
    expect(r.resultado).toBe("aplicado");
    expect(sql(`select gross_cents || '|' || status || '|' || origem from public.billing_payments where stripe_invoice_id = 'in_i1190c5';`)).toBe(
      "0|RECEIVED|stripe",
    );
    expect(sql(`select status from public.billing_contracts where organization_id = '${ORG_CUPOM_100}';`)).toBe("ativa");
    expect(sql(`select public.fn_billing_periodo_pago_vigente('${ORG_CUPOM_100}'::uuid);`)).toBe("t");

    // Cupom de 100% para sempre: a renovação zerada com o desconto provando o zero também concede.
    const fimAntes = epoch(`(select current_period_end from public.billing_contracts where organization_id = '${ORG_CUPOM_100}')`);
    const renovou = aplicar(
      "evt_i1190c6",
      "invoice.paid",
      base("in_i1190c6", {
        valor_cents: 0,
        valor_bruto_cents: 4900,
        desconto_cents: 4900,
        motivo_da_fatura: "subscription_cycle",
        periodo_inicio: epoch("now() + interval '29 days'"),
        periodo_fim: epoch("now() + interval '60 days'"),
      }),
    );
    expect(renovou.resultado).toBe("aplicado");
    expect(renovou.alarme ?? null).toBeNull();
    expect(epoch(`(select current_period_end from public.billing_contracts where organization_id = '${ORG_CUPOM_100}')`)).toBeGreaterThan(fimAntes);
  });

  it("valor zero continua recusado fora da linha RECEIVED da Stripe (pagamento manual)", () => {
    const contrato = sql(`select id from public.billing_contracts where organization_id = '${ORG_CUPOM_100}';`);
    expect(
      erroDe(`insert into public.billing_payments (organization_id, contract_id, gross_cents, status, paid_at, billing_period_start, billing_period_end, chave, origem)
        values ('${ORG_CUPOM_100}', '${contrato}', 0, 'RECEIVED_IN_CASH', now(), now(), now() + interval '1 day', gen_random_uuid(), 'manual');`),
    ).toMatch(/billing_payments_gross_cents_valido|check constraint|23514/);
  });

  it("renovação com cupom depois da compra pelo preço cheio: aplicada; desconto que não fecha continua renovacao_valor_abaixo_do_ciclo", () => {
    expect(aplicar("evt_i1190d1", "invoice.paid", compra(ORG_CUPOM_RENOVA, "cus_i1190d", "sub_i1190d", "in_i1190d1", {})).resultado).toBe("aplicado");
    const renovacao = (invoice: string, extra: Record<string, unknown>) => ({
      ...dadosPagos(ORG_CUPOM_RENOVA, "cus_i1190d", "sub_i1190d", invoice),
      periodo_inicio: epoch("now() + interval '29 days'"),
      periodo_fim: epoch("now() + interval '60 days'"),
      motivo_da_fatura: "subscription_cycle",
      ...extra,
    });
    const fimAntes = epoch(`(select current_period_end from public.billing_contracts where organization_id = '${ORG_CUPOM_RENOVA}')`);

    const errada = aplicar("evt_i1190d2", "invoice.paid", renovacao("in_i1190d2", { valor_cents: 245, valor_bruto_cents: 4900, desconto_cents: 100 }));
    expect(errada.resultado).toBe("divergente");
    expect(errada.alarme).toBe("renovacao_valor_abaixo_do_ciclo");
    expect(epoch(`(select current_period_end from public.billing_contracts where organization_id = '${ORG_CUPOM_RENOVA}')`)).toBe(fimAntes);

    const certa = aplicar("evt_i1190d3", "invoice.paid", renovacao("in_i1190d3", { valor_cents: 245, valor_bruto_cents: 4900, desconto_cents: 4655 }));
    expect(certa.resultado).toBe("aplicado");
    expect(certa.alarme ?? null).toBeNull();
    expect(sql(`select gross_cents from public.billing_payments where stripe_invoice_id = 'in_i1190d3';`)).toBe("245");
    expect(epoch(`(select current_period_end from public.billing_contracts where organization_id = '${ORG_CUPOM_RENOVA}')`)).toBeGreaterThan(fimAntes);
  });
});
