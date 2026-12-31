/**
 * Migration 1325: a exclusão automática dos dados não alcança empresa com prazo extra correndo
 * (`billing_contracts.bloqueio_a_partir_de` no futuro). Provado no Postgres real, com contraprova: o corpo antigo de
 * `fn_exclusao_candidatas` (o de `hiperbold/desfazer/desfazer-1325.sql`) roda na mesma base, numa transação desfeita.
 *
 * Roda via `pnpm test:db tests/invariants/exclusao-respeita-prazo-extra.test.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

const U = (n: number) => `1325a000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = {
  semPrazo: U(1),
  futuro: U(2),
  vencido: U(3),
  antigo: U(4),
  avisada: U(5),
  canceladaAMao: U(6),
  executando: U(7),
  manual: U(8),
  executandoOutroCaminho: U(9),
  semSincronizar: U(10),
  ativa: U(11),
} as const;
const ADMIN = U(99);

function um(consulta: string): string {
  return sql(consulta).split("\n").at(-1) ?? "";
}
function erroDe(comando: string): string | null {
  try {
    sql(comando);
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

const candidata = (org: string) =>
  um(`select count(*) from public.fn_exclusao_candidatas() where organization_id = '${org}';`) === "1";
const estado = (org: string) =>
  um(`select coalesce((select estado from public.org_exclusoes_programadas where organization_id = '${org}'), 'SEM');`);
const iniciar = (org: string) => um(`select public.fn_exclusao_iniciar('${org}', false);`);
const executar = (org: string) => erroDe(`select public.fn_exclusao_executar('${org}', null, false);`);
const existe = (org: string) => um(`select count(*) from public.organizations where id = '${org}';`) === "1";
const sincronizar = () => sql(`select public.fn_exclusao_sincronizar(90);`);
const prazo = (org: string, expr: string) =>
  sql(`update public.billing_contracts set bloqueio_a_partir_de = ${expr} where organization_id = '${org}';`);
const darPrazo = (org: string, expr: string) =>
  sql(`select public.fn_billing_estender_carencia('${org}', ${expr}, '${ADMIN}');`);
/** A programação vence e já foi avisada: sem prazo extra, a próxima rodada excluiria. */
const vencerAvisada = (org: string) =>
  sql(`update public.org_exclusoes_programadas
          set excluir_em = now() - interval '1 hour', aviso_30_dias_em = now() - interval '30 days', aviso_7_dias_em = now() - interval '7 days'
        where organization_id = '${org}';`);

/** Cliente que pagou em produção, suspenso há `dias` dias, com a carência comum vencida antes da suspensão. */
function cliente(org: string, dias: number) {
  const fim = org.slice(-2);
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name)
    values ('${org}', 'i1325-${fim}', 'Prazo ${fim} LTDA', 'Prazo ${fim}');
    update public.billing_contracts
       set plan_id = (select id from public.billing_plans where code = 'pro' and active limit 1),
           status = 'suspensa', cycle = 'monthly', current_period_end = now() - interval '${dias + 5} days',
           bloqueio_a_partir_de = now() - interval '${dias + 30} days'
     where organization_id = '${org}';
    insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, criado_em)
    select '${org}', id, 'conferidor', 'atrasada', 'suspensa', 'conferidor', now() - interval '${dias} days'
      from public.billing_contracts where organization_id = '${org}';
    with pedido as (
      insert into public.billing_orders (organization_id, ambiente, tipo, plan_id, ciclo, metodo, amount_cents, status, chave, pago_em)
      values ('${org}', 'producao', 'assinatura', (select id from public.billing_plans where code = 'pro' and active limit 1),
              'monthly', 'PIX', 9900, 'pago', gen_random_uuid(), now() - interval '200 days')
      returning id
    )
    insert into public.billing_payments (organization_id, contract_id, asaas_payment_id, gross_cents, status, paid_at, chave, origem, order_id)
    select '${org}', c.id, 'pay_i1325_${fim}', 9900, 'CONFIRMED', now() - interval '200 days', gen_random_uuid(), 'asaas', (select id from pedido)
      from public.billing_contracts c where c.organization_id = '${org}';
  `);
}

beforeAll(() => {
  sql(`insert into auth.users (id, email) values ('${ADMIN}', 'i1325@invariant.test') on conflict (id) do nothing;`);
  for (const org of Object.values(ORG)) cliente(org, 50);
});

describe("quem entra na contagem", () => {
  it("sem prazo (nulo) e com prazo anterior à suspensão: igual a antes, suspensão + 90 dias", () => {
    prazo(ORG.semPrazo, "null");
    sincronizar();
    for (const org of [ORG.semPrazo, ORG.antigo]) {
      expect(candidata(org)).toBe(true);
      expect(
        um(`select (x.excluir_em = e.criado_em + interval '90 days' and x.fim_da_assinatura_em = e.criado_em)::text
              from public.org_exclusoes_programadas x
              join public.billing_contract_eventos e on e.organization_id = x.organization_id and e.para = 'suspensa'
             where x.organization_id = '${org}';`),
      ).toBe("true");
    }
  });

  it("prazo no futuro: não é candidata nem fica programada", () => {
    prazo(ORG.futuro, "now() + interval '10 days'");
    expect(candidata(ORG.futuro)).toBe(false);
    sincronizar();
    expect(estado(ORG.futuro)).toBe("SEM");
  });

  it("prazo vencido: os 90 dias contam do fim do prazo", () => {
    prazo(ORG.vencido, "now() - interval '2 days'");
    sincronizar();
    expect(
      um(`select (x.excluir_em = bc.bloqueio_a_partir_de + interval '90 days')::text
            from public.org_exclusoes_programadas x join public.billing_contracts bc using (organization_id)
           where x.organization_id = '${ORG.vencido}';`),
    ).toBe("true");
  });

  it("contraprova: a função antiga listava quem tem prazo no futuro, e a nova não", () => {
    const desfazer = readFileSync(join(process.cwd(), "hiperbold/desfazer/desfazer-1325.sql"), "utf8");
    const inicio = desfazer.indexOf("create or replace function public.fn_exclusao_candidatas()");
    const antiga = desfazer.slice(inicio, desfazer.indexOf("$$;", inicio) + 3);
    expect(antiga).not.toContain("bloqueio_a_partir_de");
    const saida = sql(`
      begin;
      ${antiga}
      select 'antiga=' || count(*) from public.fn_exclusao_candidatas() where organization_id = '${ORG.futuro}';
      rollback;
      select 'nova=' || count(*) from public.fn_exclusao_candidatas() where organization_id = '${ORG.futuro}';
    `);
    expect(saida).toContain("antiga=1");
    expect(saida).toContain("nova=0");
  });
});

describe("prazo dado com a exclusão já agendada e avisada", () => {
  it("controle: vencida e avisada, sem prazo extra, a guarda deixa excluir", () => {
    vencerAvisada(ORG.avisada);
    expect(um(`select public.fn_exclusao_pode_executar('${ORG.avisada}', false);`)).toBe("ok");
  });

  it("dar o prazo tira a programação na hora, e nada executa antes nem depois da sincronização", () => {
    darPrazo(ORG.avisada, "now() + interval '20 days'");
    expect(estado(ORG.avisada)).toBe("SEM");
    expect(iniciar(ORG.avisada)).toBe("exclusao_nao_programada");
    sincronizar();
    expect(estado(ORG.avisada)).toBe("SEM");
    expect(executar(ORG.avisada)).toMatch(/exclusao_nao_programada/);
    expect(existe(ORG.avisada)).toBe(true);
  });

  it("vencido o prazo: volta programada para prazo + 90 dias, sem nenhum aviso marcado", () => {
    prazo(ORG.avisada, "now() - interval '1 hour'");
    sincronizar();
    expect(
      um(`select (x.estado = 'programada' and x.excluir_em = bc.bloqueio_a_partir_de + interval '90 days'
                  and x.aviso_30_dias_em is null and x.aviso_7_dias_em is null)::text
            from public.org_exclusoes_programadas x join public.billing_contracts bc using (organization_id)
           where x.organization_id = '${ORG.avisada}';`),
    ).toBe("true");
    expect(iniciar(ORG.avisada)).toBe("exclusao_ainda_nao_venceu");
  });

  it("a guarda segura mesmo que o prazo entre por outro caminho e a sincronização não tenha rodado", () => {
    vencerAvisada(ORG.semSincronizar);
    prazo(ORG.semSincronizar, "now() + interval '5 days'");
    expect(iniciar(ORG.semSincronizar)).toBe("exclusao_em_prazo_extra");
    expect(executar(ORG.semSincronizar)).toMatch(/exclusao_em_prazo_extra/);
    // prazo já vencido, mas a data gravada ainda é a de antes dele
    prazo(ORG.semSincronizar, "now() - interval '1 hour'");
    expect(iniciar(ORG.semSincronizar)).toBe("exclusao_ainda_nao_venceu");
    expect(executar(ORG.semSincronizar)).toMatch(/exclusao_ainda_nao_venceu/);
    sincronizar();
    expect(
      um(`select (excluir_em > now() + interval '89 days' and aviso_7_dias_em is null)::text
            from public.org_exclusoes_programadas where organization_id = '${ORG.semSincronizar}';`),
    ).toBe("true");
    expect(existe(ORG.semSincronizar)).toBe(true);
  });

  it("a que o admin cancelou à mão continua cancelada durante o prazo e depois dele", () => {
    expect(um(`select public.fn_exclusao_cancelar('${ORG.canceladaAMao}', '${ADMIN}');`)).toBe("cancelada");
    darPrazo(ORG.canceladaAMao, "now() + interval '20 days'");
    sincronizar();
    expect(estado(ORG.canceladaAMao)).toBe("cancelada");
    prazo(ORG.canceladaAMao, "now() - interval '1 hour'");
    sincronizar();
    expect(estado(ORG.canceladaAMao)).toBe("cancelada");
  });
});

describe("exclusão que já tinha começado", () => {
  it("dar o prazo interrompe: não executa, e o contrato pode ser reativado", () => {
    vencerAvisada(ORG.executando);
    expect(iniciar(ORG.executando)).toBe("ok");
    darPrazo(ORG.executando, "now() + interval '20 days'");
    expect(executar(ORG.executando)).toMatch(/exclusao_nao_programada/);
    expect(erroDe(`update public.billing_contracts set status = 'ativa' where organization_id = '${ORG.executando}';`)).toBeNull();
    expect(existe(ORG.executando)).toBe(true);
  });

  it("prazo por outro caminho, já vencido: a sincronização refaz a data e os avisos", () => {
    vencerAvisada(ORG.executandoOutroCaminho);
    expect(iniciar(ORG.executandoOutroCaminho)).toBe("ok");
    prazo(ORG.executandoOutroCaminho, "now() - interval '1 hour'");
    expect(executar(ORG.executandoOutroCaminho)).toMatch(/exclusao_ainda_nao_venceu/);
    sincronizar();
    expect(
      um(`select (estado = 'programada' and excluir_em > now() + interval '89 days' and aviso_7_dias_em is null)::text
            from public.org_exclusoes_programadas where organization_id = '${ORG.executandoOutroCaminho}';`),
    ).toBe("true");
  });
});

describe("programação manual e exclusão forçada", () => {
  it("a manual agendada vai para 31 dias depois do prazo, com avisos zerados", () => {
    sql(`select public.fn_exclusao_programar('${ORG.manual}', now() + interval '3 days', '${ADMIN}');
         update public.org_exclusoes_programadas set aviso_7_dias_em = now() where organization_id = '${ORG.manual}';`);
    darPrazo(ORG.manual, "now() + interval '20 days'");
    expect(
      um(`select (x.origem = 'manual' and x.excluir_em = bc.bloqueio_a_partir_de + interval '31 days' and x.aviso_7_dias_em is null)::text
            from public.org_exclusoes_programadas x join public.billing_contracts bc using (organization_id)
           where x.organization_id = '${ORG.manual}';`),
    ).toBe("true");
  });

  it("manual com data dentro do prazo espera o prazo; a forçada do admin continua passando", () => {
    sql(`select public.fn_exclusao_programar('${ORG.manual}', now() - interval '1 hour', '${ADMIN}');`);
    expect(iniciar(ORG.manual)).toBe("exclusao_em_prazo_extra");
    expect(um(`select public.fn_exclusao_pode_executar('${ORG.manual}', true);`)).toBe("ok");
  });

  it("contrato ativo: a carência não mexe na exclusão manual, como antes", () => {
    sql(`update public.billing_contracts set status = 'ativa' where organization_id = '${ORG.ativa}';
         select public.fn_exclusao_programar('${ORG.ativa}', now() - interval '1 hour', '${ADMIN}');`);
    darPrazo(ORG.ativa, "now() + interval '20 days'");
    expect(um(`select public.fn_exclusao_pode_executar('${ORG.ativa}', false);`)).toBe("ok");
  });
});

describe("permissões das funções recriadas", () => {
  it("só service_role executa, e o search_path é fixo", () => {
    for (const f of [
      "fn_exclusao_candidatas()",
      "fn_exclusao_sincronizar(integer)",
      "fn_exclusao_pode_executar(uuid, boolean)",
      "fn_billing_estender_carencia(uuid, timestamptz, uuid)",
    ]) {
      const acl = (papel: string) => um(`select has_function_privilege('${papel}', 'public.${f}', 'execute')::text;`);
      expect([acl("anon"), acl("authenticated"), acl("service_role")]).toEqual(["false", "false", "true"]);
      expect(um(`select (prosecdef and 'search_path=public, pg_temp' = any(proconfig))::text from pg_proc where oid = 'public.${f}'::regprocedure;`)).toBe("true");
    }
  });
});
