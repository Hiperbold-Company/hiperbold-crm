/**
 * 1268 (D-254): a Checkout Session da Stripe dos planos entra na trava de troca de gateway.
 *
 * Mede no banco que o baseline instala:
 * - `billing_stripe_sessoes_checkout` é deny-all (RLS ligada sem policy, nada para anon/authenticated,
 *   service_role só SELECT), e as três funções novas não são alcançáveis por anon/authenticated;
 * - `fn_billing_impedimento_de_troca_de_gateway` conta a sessão NÃO expirada e não encerrada
 *   (`checkout_stripe_aberto`), ignora a expirada e a encerrada, e a deixa por ÚLTIMO (outro impedimento vence);
 * - `fn_billing_stripe_registrar_sessao_checkout` relê a trava e o país antes de gravar, é idempotente pelo id
 *   e recusa sessão já gravada para outra organização (isolamento entre duas organizações).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

const ORG = "a1268000-0000-4000-8000-0000000000a1";
const ORG_OUTRA = "a1268000-0000-4000-8000-0000000000b2";
const ORG_BR = "a1268000-0000-4000-8000-0000000000c3";
const ORG_PIX = "a1268000-0000-4000-8000-0000000000d4";

function erroDe(script: string): string | null {
  try {
    sql(script);
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

function prepararOrg(org: string, pais: string | null): void {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name, country)
    values ('${org}', 'i1268-${org.slice(-2)}', 'i1268 LLC', 'i1268', ${pais === null ? "null" : `'${pais}'`})
    on conflict (id) do update set country = excluded.country;
    insert into public.billing_contracts (organization_id, plan_id, status, current_period_end)
    values ('${org}', (select id from public.billing_plans where code = 'pro' and active limit 1), 'avaliacao', now() + interval '3 days')
    on conflict (organization_id) do update set status = 'avaliacao', current_period_end = now() + interval '3 days',
      stripe_subscription_id = null, stripe_assinatura_encerrada_em = null,
      asaas_subscription_id = null, asaas_assinatura_encerrada_em = null, cancel_at_period_end = false;
  `);
}

function trava(org: string): string {
  return sql(`select coalesce(public.fn_billing_impedimento_de_troca_de_gateway('${org}'::uuid), 'nada');`);
}

function registrar(org: string, sessao: string, expira = "now() + interval '35 minutes'"): string {
  return sql(`select public.fn_billing_stripe_registrar_sessao_checkout('${org}'::uuid, 'teste', '${sessao}', ${expira}, null);`);
}

function gravadas(sessao: string): string {
  return sql(`select count(*) from public.billing_stripe_sessoes_checkout where stripe_session_id = '${sessao}';`);
}

beforeAll(() => {
  prepararOrg(ORG, "US");
  prepararOrg(ORG_OUTRA, "US");
  prepararOrg(ORG_BR, "BR");
  prepararOrg(ORG_PIX, "US");
});

describe("1268: `billing_stripe_sessoes_checkout` é deny-all", () => {
  it("RLS ligada e nenhuma policy", () => {
    expect(sql(`select relrowsecurity from pg_class where oid = 'public.billing_stripe_sessoes_checkout'::regclass;`)).toBe("t");
    expect(sql(`select count(*) from pg_policies where schemaname = 'public' and tablename = 'billing_stripe_sessoes_checkout';`)).toBe("0");
  });

  it("anon e authenticated barrados por permission denied; service_role lê e não escreve", () => {
    for (const papel of ["anon", "authenticated"]) {
      expect(erroDe(`set role ${papel}; select * from public.billing_stripe_sessoes_checkout; reset role;`)).toContain("permission denied");
    }
    const privs = sql(`
      select coalesce(string_agg(distinct privilege_type, ',' order by privilege_type), 'NENHUM')
        from information_schema.role_table_grants
       where table_schema = 'public' and table_name = 'billing_stripe_sessoes_checkout' and grantee = 'service_role';`);
    expect(privs).toContain("SELECT");
    for (const escrita of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) expect(privs).not.toContain(escrita);
  });

  it.each([
    "fn_billing_stripe_registrar_sessao_checkout(uuid, text, text, timestamptz, uuid)",
    "fn_billing_stripe_sessoes_checkout_abertas(uuid)",
    "fn_billing_stripe_encerrar_sessao_checkout(uuid, text)",
    "fn_billing_impedimento_de_troca_de_gateway(uuid)",
  ])("%s: só service_role executa", (assinatura) => {
    for (const papel of ["anon", "authenticated"]) {
      expect(sql(`select has_function_privilege('${papel}', 'public.${assinatura}', 'execute');`)).toBe("f");
    }
    expect(sql(`select has_function_privilege('service_role', 'public.${assinatura}', 'execute');`)).toBe("t");
  });
});

describe("1268: a trava conta a sessão de checkout viva e ignora a expirada", () => {
  it("sem sessão nada impede; gravada e viva, a trava devolve checkout_stripe_aberto", () => {
    expect(trava(ORG)).toBe("nada");
    expect(registrar(ORG, "cs_test_i1268a1")).toBe("registrada");
    expect(trava(ORG)).toBe("checkout_stripe_aberto");
    expect(sql(`select string_agg(stripe_session_id || ':' || modo, ',') from public.fn_billing_stripe_sessoes_checkout_abertas('${ORG}'::uuid);`)).toBe(
      "cs_test_i1268a1:teste",
    );
  });

  it("a mesma sessão de novo (mesma chave de idempotência) não duplica", () => {
    expect(registrar(ORG, "cs_test_i1268a1")).toBe("registrada");
    expect(gravadas("cs_test_i1268a1")).toBe("1");
  });

  it("sessão com expira_em no passado não conta", () => {
    sql(`update public.billing_stripe_sessoes_checkout set expira_em = now() - interval '1 second' where stripe_session_id = 'cs_test_i1268a1';`);
    expect(trava(ORG)).toBe("nada");
    expect(sql(`select count(*) from public.fn_billing_stripe_sessoes_checkout_abertas('${ORG}'::uuid);`)).toBe("0");
  });

  it("sessão encerrada (expirada na Stripe pela troca de país) não conta, e encerrar de novo é inócuo", () => {
    expect(registrar(ORG, "cs_test_i1268a2")).toBe("registrada");
    expect(trava(ORG)).toBe("checkout_stripe_aberto");
    expect(sql(`select public.fn_billing_stripe_encerrar_sessao_checkout('${ORG}'::uuid, 'cs_test_i1268a2');`)).toBe("t");
    expect(trava(ORG)).toBe("nada");
    expect(sql(`select public.fn_billing_stripe_encerrar_sessao_checkout('${ORG}'::uuid, 'cs_test_i1268a2');`)).toBe("f");
  });

  it("a sessão vem por último: outro impedimento vence, e a gravação é recusada sem gravar", () => {
    expect(registrar(ORG_PIX, "cs_test_i1268d1")).toBe("registrada");
    sql(`select public.fn_billing_registrar_pagamento('${ORG_PIX}'::uuid, (current_date + 300), 99900, gen_random_uuid(), 'i1268 pix anual', null);`);
    expect(trava(ORG_PIX)).toBe("periodo_pago_vigente");
    expect(registrar(ORG_PIX, "cs_test_i1268d2")).toBe("periodo_pago_vigente");
    expect(gravadas("cs_test_i1268d2")).toBe("0");
  });
});

describe("1268: a gravação relê o país e isola a organização", () => {
  it("país fora dos EUA: provedor_diferente, nada gravado", () => {
    expect(registrar(ORG_BR, "cs_test_i1268c1")).toBe("provedor_diferente");
    expect(gravadas("cs_test_i1268c1")).toBe("0");
    expect(trava(ORG_BR)).toBe("nada");
  });

  it("sessão já gravada para outra organização é recusada, e a outra não passa a contar", () => {
    expect(registrar(ORG, "cs_test_i1268a3")).toBe("registrada");
    expect(erroDe(`select public.fn_billing_stripe_registrar_sessao_checkout('${ORG_OUTRA}'::uuid, 'teste', 'cs_test_i1268a3', now() + interval '35 minutes', null);`)).toContain(
      "billing_sessao_de_outra_organizacao",
    );
    expect(trava(ORG_OUTRA)).toBe("nada");
    expect(sql(`select public.fn_billing_stripe_encerrar_sessao_checkout('${ORG_OUTRA}'::uuid, 'cs_test_i1268a3');`)).toBe("f");
    expect(trava(ORG)).toBe("checkout_stripe_aberto");
  });

  it("id fora do formato da Stripe é recusado antes da trava", () => {
    expect(erroDe(`select public.fn_billing_stripe_registrar_sessao_checkout('${ORG}'::uuid, 'teste', 'cs_test_x/../y', now() + interval '35 minutes', null);`)).toContain(
      "billing_sessao_invalida",
    );
  });
});
