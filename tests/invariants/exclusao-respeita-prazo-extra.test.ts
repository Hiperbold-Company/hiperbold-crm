/**
 * Migration 1325: a exclusão automática dos dados não alcança empresa com prazo extra correndo
 * (`billing_contracts.bloqueio_a_partir_de` no futuro). Provado no Postgres real, com contraprova: o corpo antigo de
 * `fn_exclusao_candidatas` (o de `hiperbold/desfazer/desfazer-1325.sql`) roda na mesma base, numa transação desfeita.
 * E a exclusão MANUAL programada com a assinatura terminada não sobrevive ao pagamento, também com contraprova. As
 * corridas (prazo × execução, pagamento × execução) usam duas sessões de verdade.
 *
 * Roda via `pnpm test:db tests/invariants/exclusao-respeita-prazo-extra.test.ts`.
 */
import { spawn } from "node:child_process";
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
  manualPaga: U(12),
  manualPagaNoPrazo: U(13),
  manualDeAtiva: U(14),
  manualAntiga: U(15),
  manualAtrasada: U(16),
  corridaPrazo1: U(17),
  corridaPrazo2: U(18),
  corridaPago1: U(19),
  corridaPago2: U(20),
  corridaPago3: U(21),
  corridaSinc: U(22),
  saiPorPrazo: U(23),
  pagouAntes: U(24),
  cancelouEVoltou: U(25),
  semAuditoria: U(26),
  semAlarme: U(27),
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

const programar = (org: string, expr: string, confirmar = false) =>
  um(`select public.fn_exclusao_programar('${org}', ${expr}, '${ADMIN}', ${confirmar}) ->> 'excluir_em';`);
/** A chamada do código que está no ar antes do deploy: três parâmetros nomeados. */
const programarAntigo = (org: string) =>
  `select public.fn_exclusao_programar(p_org => '${org}', p_quando => now() + interval '5 days', p_actor => '${ADMIN}');`;
const situacao = (org: string, status: string) =>
  sql(`update public.billing_contracts set status = '${status}' where organization_id = '${org}';`);
const auditoria = (org: string, acao: string, origem: string) =>
  um(`select count(*) from public.api_audit_log where organization_id = '${org}' and action = '${acao}'
        and metadata->>'origem' = '${origem}' and metadata ? 'excluir_em_antes';`);
/** Corpo antigo de uma função, tirado do script de desfazer. */
function corpoAntigo(funcao: string): string {
  const desfazer = readFileSync(join(process.cwd(), "hiperbold/desfazer/desfazer-1325.sql"), "utf8");
  const inicio = desfazer.indexOf(`create or replace function public.${funcao}(`);
  expect(inicio, funcao).toBeGreaterThan(-1);
  return desfazer.slice(inicio, desfazer.indexOf("$$;", inicio) + 3);
}
/** Outra sessão, sem esperar: devolve saída e erro quando terminar. */
function sessao(script: string): Promise<{ saida: string; erro: string }> {
  const args = ["-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"];
  return new Promise((resolve) => {
    const filho = process.env.TEST_DB_PSQL
      ? spawn(process.env.TEST_DB_PSQL, [process.env.TEST_DB_CONN ?? "postgres://postgres@localhost/postgres", ...args])
      : spawn("docker", ["exec", "-i", process.env.TEST_DB_CONTAINER as string, "psql", "-U", "postgres", "-d", "postgres", ...args]);
    let saida = "";
    let erro = "";
    filho.stdout.on("data", (d) => (saida += String(d)));
    filho.stderr.on("data", (d) => (erro += String(d)));
    filho.on("close", () => resolve({ saida: saida.trim(), erro }));
    filho.stdin.end(script);
  });
}
/** A primeira sessão segura a transação aberta por 3 s; a segunda começa 1 s depois e tem de esperar por ela. */
async function corrida(primeira: string, segunda: string) {
  const a = sessao(`begin; ${primeira} select pg_sleep(3); commit;`);
  await new Promise((r) => setTimeout(r, 1000));
  const inicio = Date.now();
  const b = await sessao(segunda);
  return { a: await a, b, esperou: Date.now() - inicio > 1000 };
}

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
    const antiga = corpoAntigo("fn_exclusao_candidatas");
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
  it("dar prazo é RECUSADO com código próprio, a data não muda, e a barreira contra a reativação continua", () => {
    vencerAvisada(ORG.executando);
    expect(iniciar(ORG.executando)).toBe("ok");
    const antes = um(`select bloqueio_a_partir_de from public.billing_contracts where organization_id = '${ORG.executando}';`);
    expect(erroDe(`select public.fn_billing_estender_carencia('${ORG.executando}', now() + interval '20 days', '${ADMIN}');`)).toMatch(
      /billing_carencia_exclusao_em_andamento/,
    );
    expect(um(`select bloqueio_a_partir_de from public.billing_contracts where organization_id = '${ORG.executando}';`)).toBe(antes);
    expect(estado(ORG.executando)).toBe("executando");
    expect(erroDe(`update public.billing_contracts set status = 'ativa' where organization_id = '${ORG.executando}';`)).toMatch(
      /billing_org_em_exclusao/,
    );
    // não fica presa: a rodada seguinte retoma e termina
    sincronizar();
    // pagou no meio: a linha que lib/billing/alarme-pagamento-em-exclusao.ts grava sobrevive à empresa; o aviso não
    sql(`set role service_role;
         insert into public.api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
         values ('${ORG.executando}', 'org.payment_refused_during_deletion', 'organization', '${ORG.executando}', true,
                 jsonb_build_object('organization_id', '${ORG.executando}', 'evento_id', 'evt_1'));
         insert into public.billing_trigger_alarmes (organization_id, gatilho, falha)
         values ('${ORG.executando}', 'pagamento_com_exclusao_em_andamento', 'x');`);
    expect(iniciar(ORG.executando)).toBe("ok");
    expect(executar(ORG.executando)).toBeNull();
    expect(
      um(`select (organization_id is null and metadata->>'organization_id' = '${ORG.executando}')::text from public.api_audit_log
           where action = 'org.payment_refused_during_deletion' and resource_id = '${ORG.executando}';`),
    ).toBe("true");
    expect(um(`select count(*) from public.billing_trigger_alarmes where organization_id = '${ORG.executando}';`)).toBe("0");
    expect(existe(ORG.executando)).toBe(false);
  });

  it("prazo por outro caminho: o banco não é apagado enquanto vale, o admin recebe o aviso, e depois a exclusão retoma", () => {
    const org = ORG.executandoOutroCaminho;
    vencerAvisada(org);
    expect(iniciar(org)).toBe("ok");
    prazo(org, "now() + interval '5 days'");
    expect(executar(org)).toMatch(/exclusao_em_prazo_extra/);
    expect(iniciar(org)).toBe("exclusao_em_prazo_extra");
    sincronizar();
    expect(estado(org)).toBe("executando");
    expect(existe(org)).toBe(true);
    expect(
      um(`select count(*) from public.billing_trigger_alarmes
           where organization_id = '${org}' and gatilho = 'fn_billing_contracts_prazo_com_exclusao_em_andamento';`),
    ).toBe("1");
    prazo(org, "now() - interval '1 hour'");
    expect(iniciar(org)).toBe("ok");
  });
});

describe("a exclusão manual respeita o prazo", () => {
  it("prazo dado depois: vai para 31 dias depois dele, com avisos zerados e auditoria", () => {
    programar(ORG.manual, "now() + interval '3 days'");
    sql(`update public.org_exclusoes_programadas set aviso_7_dias_em = now() where organization_id = '${ORG.manual}';`);
    darPrazo(ORG.manual, "now() + interval '20 days'");
    expect(
      um(`select (x.origem = 'manual' and x.excluir_em = bc.bloqueio_a_partir_de + interval '31 days' and x.aviso_7_dias_em is null)::text
            from public.org_exclusoes_programadas x join public.billing_contracts bc using (organization_id)
           where x.organization_id = '${ORG.manual}';`),
    ).toBe("true");
    expect(auditoria(ORG.manual, "org.deletion_scheduled", "prazo_extra")).toBe("1");
  });

  it("programar durante o prazo devolve e grava a data efetiva; data já depois dele fica como pedida", () => {
    const efetiva = programar(ORG.manual, "now() + interval '2 days'");
    expect(
      um(`select (bc.bloqueio_a_partir_de + interval '31 days' = '${efetiva}'::timestamptz and x.excluir_em = '${efetiva}'::timestamptz)::text
            from public.org_exclusoes_programadas x join public.billing_contracts bc using (organization_id)
           where x.organization_id = '${ORG.manual}';`),
    ).toBe("true");
    const longe = um(`select now() + interval '100 days';`);
    expect(um(`select ('${programar(ORG.manual, `'${longe}'::timestamptz`)}'::timestamptz = '${longe}'::timestamptz)::text;`)).toBe("true");
  });

  it("a guarda segura a manual vencida enquanto o prazo vale; a forçada do admin continua passando", () => {
    sql(`update public.org_exclusoes_programadas set excluir_em = now() - interval '1 hour' where organization_id = '${ORG.manual}';`);
    expect(iniciar(ORG.manual)).toBe("exclusao_em_prazo_extra");
    expect(um(`select public.fn_exclusao_pode_executar('${ORG.manual}', true);`)).toBe("ok");
  });

  it("a sincronização leva a manual de qualquer outro caminho (de antes da 1325, fn_billing_dar_carencia, atrasada)", () => {
    programar(ORG.manualAntiga, "now() + interval '3 days'");
    prazo(ORG.manualAntiga, "null");
    sql(`select public.fn_billing_dar_carencia(id, 15) from public.billing_contracts where organization_id = '${ORG.manualAntiga}';`);
    situacao(ORG.manualAtrasada, "atrasada");
    programar(ORG.manualAtrasada, "now() + interval '3 days'", true);
    prazo(ORG.manualAtrasada, "now() + interval '10 days'");
    sql(`update public.org_exclusoes_programadas set aviso_7_dias_em = now()
          where organization_id in ('${ORG.manualAntiga}', '${ORG.manualAtrasada}');`);
    const r = JSON.parse(um(`select public.fn_exclusao_sincronizar(90);`)) as Record<string, number>;
    expect(r.manuais_adiadas).toBeGreaterThanOrEqual(2);
    for (const org of [ORG.manualAntiga, ORG.manualAtrasada]) {
      expect(
        um(`select (x.excluir_em = bc.bloqueio_a_partir_de + interval '31 days' and x.aviso_7_dias_em is null)::text
              from public.org_exclusoes_programadas x join public.billing_contracts bc using (organization_id)
             where x.organization_id = '${org}';`),
      ).toBe("true");
      expect(auditoria(org, "org.deletion_scheduled", "prazo_extra")).toBe("1");
    }
    expect((JSON.parse(um(`select public.fn_exclusao_sincronizar(90);`)) as Record<string, number>).manuais_adiadas).toBe(0);
  });

  it("contrato ativo: a carência não mexe na exclusão manual", () => {
    situacao(ORG.ativa, "ativa");
    programar(ORG.ativa, "now() - interval '1 hour'", true);
    darPrazo(ORG.ativa, "now() + interval '20 days'");
    expect(um(`select public.fn_exclusao_pode_executar('${ORG.ativa}', false);`)).toBe("ok");
  });
});

describe("a exclusão manual não sobrevive ao pagamento", () => {
  it("contraprova: com o trigger e a guarda antigos, a manual vencida apagaria quem voltou a pagar", () => {
    programar(ORG.manualPaga, "now() - interval '1 hour'");
    const saida = sql(`
      begin;
      ${corpoAntigo("fn_billing_contracts_barra_reativacao_em_exclusao")}
      ${corpoAntigo("fn_exclusao_pode_executar")}
      update public.billing_contracts set status = 'ativa' where organization_id = '${ORG.manualPaga}';
      select 'antiga=' || public.fn_exclusao_iniciar('${ORG.manualPaga}', false);
      rollback;
    `);
    expect(saida).toContain("antiga=ok");
  });

  it("vencida ou não vencida, sai na mesma transação do pagamento, com auditoria, e nada executa", () => {
    programar(ORG.manualPagaNoPrazo, "now() + interval '40 days'");
    for (const org of [ORG.manualPaga, ORG.manualPagaNoPrazo]) {
      expect(estado(org)).toBe("programada");
      situacao(org, "ativa");
      expect(estado(org)).toBe("SEM");
      expect(auditoria(org, "org.deletion_cancelled", "reativacao")).toBe("1");
      expect(iniciar(org)).toBe("exclusao_nao_programada");
      expect(executar(org)).toMatch(/exclusao_nao_programada/);
      expect(existe(org)).toBe(true);
    }
  });

  it("pagamento desfeito (rollback): a programação e a auditoria não mudam", () => {
    situacao(ORG.manualPaga, "cancelada");
    programar(ORG.manualPaga, "now() + interval '40 days'");
    sql(`begin; update public.billing_contracts set status = 'ativa' where organization_id = '${ORG.manualPaga}'; rollback;`);
    expect(estado(ORG.manualPaga)).toBe("programada");
    expect(auditoria(ORG.manualPaga, "org.deletion_cancelled", "reativacao")).toBe("1");
  });

  it("reforço na guarda: se o trigger não rodar, a manual de assinatura terminada ainda é recusada", () => {
    sql(`update public.org_exclusoes_programadas set excluir_em = now() - interval '1 hour' where organization_id = '${ORG.manualPaga}';
         alter table public.billing_contracts disable trigger trg_billing_contracts_barra_reativacao_em_exclusao;
         update public.billing_contracts set status = 'ativa' where organization_id = '${ORG.manualPaga}';
         alter table public.billing_contracts enable trigger trg_billing_contracts_barra_reativacao_em_exclusao;`);
    expect(iniciar(ORG.manualPaga)).toBe("exclusao_org_reativada");
  });

  it("manual programada com o contrato JÁ ativo: executa como hoje", () => {
    situacao(ORG.manualDeAtiva, "ativa");
    programar(ORG.manualDeAtiva, "now() - interval '1 hour'", true);
    expect(iniciar(ORG.manualDeAtiva)).toBe("ok");
    expect(executar(ORG.manualDeAtiva)).toBeNull();
    expect(existe(ORG.manualDeAtiva)).toBe(false);
  });
});

describe("programar com a assinatura valendo", () => {
  it("recusa sem a confirmação (também na chamada antiga, de três parâmetros), e com ela aceita", () => {
    for (const status of ["ativa", "atrasada", "avaliacao"]) {
      situacao(ORG.cancelouEVoltou, status);
      expect(erroDe(programarAntigo(ORG.cancelouEVoltou)), status).toMatch(/exclusao_assinatura_valendo/);
    }
    expect(estado(ORG.cancelouEVoltou)).not.toBe("SEM"); // segue a automática de quando estava suspensa
    expect(um(`select origem from public.org_exclusoes_programadas where organization_id = '${ORG.cancelouEVoltou}';`)).toBe("automatica");
    situacao(ORG.cancelouEVoltou, "ativa");
    programar(ORG.cancelouEVoltou, "now() + interval '40 days'", true);
    expect(um(`select origem from public.org_exclusoes_programadas where organization_id = '${ORG.cancelouEVoltou}';`)).toBe("manual");
  });

  it("essa programação também sai se a empresa cancelar e depois voltar a pagar", () => {
    situacao(ORG.cancelouEVoltou, "cancelada");
    expect(estado(ORG.cancelouEVoltou)).toBe("programada");
    situacao(ORG.cancelouEVoltou, "ativa");
    expect(estado(ORG.cancelouEVoltou)).toBe("SEM");
  });

  it("assinatura terminada: a chamada antiga continua funcionando, e só existe uma assinatura da função", () => {
    expect(erroDe(programarAntigo(ORG.semAlarme))).toBeNull();
    expect(um(`select count(*) from pg_proc where proname = 'fn_exclusao_programar';`)).toBe("1");
  });

  it("a empresa paga entre o admin abrir a tela e confirmar: recusa; contraprova, a função antiga aceitava", async () => {
    const pagar = `update public.billing_contracts set status = 'ativa' where organization_id = '${ORG.pagouAntes}';`;
    const antiga = sql(`
      begin;
      drop function public.fn_exclusao_programar(uuid, timestamptz, uuid, boolean);
      ${corpoAntigo("fn_exclusao_programar")}
      ${pagar}
      ${programarAntigo(ORG.pagouAntes)}
      select 'antiga=' || origem from public.org_exclusoes_programadas where organization_id = '${ORG.pagouAntes}';
      rollback;
    `);
    expect(antiga).toContain("antiga=manual");
    const r = await corrida(pagar, programarAntigo(ORG.pagouAntes));
    expect(r.a.erro).toBe("");
    expect(r.esperou).toBe(true);
    expect(r.b.erro).toMatch(/exclusao_assinatura_valendo/);
    expect(um(`select count(*) from public.org_exclusoes_programadas where organization_id = '${ORG.pagouAntes}' and origem = 'manual';`)).toBe("0");
  });
});

describe("falha de registro não derruba o pagamento nem o prazo", () => {
  /** Um gatilho que recusa todo insert na tabela, só dentro da transação do teste. */
  const quebrar = (tabela: string) => `
    create function public.tmp_i1325_recusa() returns trigger language plpgsql as $f$ begin raise exception 'registro_quebrado'; end $f$;
    create trigger tmp_i1325_recusa before insert on public.${tabela} for each row execute function public.tmp_i1325_recusa();`;
  const consertar = (tabela: string) => `drop trigger tmp_i1325_recusa on public.${tabela}; drop function public.tmp_i1325_recusa();`;

  it("auditoria falhando: o pagamento passa e a exclusão manual sai mesmo assim", () => {
    programar(ORG.semAuditoria, "now() + interval '40 days'");
    sql(`begin; ${quebrar("api_audit_log")}
         update public.billing_contracts set status = 'ativa' where organization_id = '${ORG.semAuditoria}';
         ${consertar("api_audit_log")} commit;`);
    expect(um(`select status from public.billing_contracts where organization_id = '${ORG.semAuditoria}';`)).toBe("ativa");
    expect(estado(ORG.semAuditoria)).toBe("SEM");
    expect(auditoria(ORG.semAuditoria, "org.deletion_cancelled", "reativacao")).toBe("0");
  });

  it("a remoção falhando derruba o pagamento: a exclusão não sobrevive calada a quem pagou", () => {
    situacao(ORG.semAuditoria, "cancelada");
    programar(ORG.semAuditoria, "now() + interval '40 days'");
    expect(
      erroDe(`begin;
        create function public.tmp_i1325_recusa() returns trigger language plpgsql as $f$ begin raise exception 'registro_quebrado'; end $f$;
        create trigger tmp_i1325_recusa before delete on public.org_exclusoes_programadas for each row execute function public.tmp_i1325_recusa();
        update public.billing_contracts set status = 'ativa' where organization_id = '${ORG.semAuditoria}'; commit;`),
    ).toMatch(/registro_quebrado/);
    expect(um(`select status from public.billing_contracts where organization_id = '${ORG.semAuditoria}';`)).toBe("cancelada");
  });

  it("aviso falhando: o prazo dado com a exclusão em andamento é gravado mesmo assim", () => {
    sql(`update public.org_exclusoes_programadas set estado = 'executando' where organization_id = '${ORG.semAlarme}';`);
    sql(`begin; ${quebrar("billing_trigger_alarmes")}
         update public.billing_contracts set bloqueio_a_partir_de = now() + interval '5 days' where organization_id = '${ORG.semAlarme}';
         ${consertar("billing_trigger_alarmes")} commit;`);
    expect(um(`select (bloqueio_a_partir_de > now())::text from public.billing_contracts where organization_id = '${ORG.semAlarme}';`)).toBe("true");
    expect(um(`select count(*) from public.billing_trigger_alarmes where organization_id = '${ORG.semAlarme}';`)).toBe("0");
  });
});

describe("auditoria e contagem do prazo na automática", () => {
  it("dar o prazo audita a automática removida, com a data antiga e quem deu", () => {
    expect(
      um(`select (count(*) = 1 and bool_and(actor_user_id = '${ADMIN}' and acting_as_platform_admin))::text from public.api_audit_log
           where organization_id = '${ORG.avisada}' and action = 'org.deletion_cancelled' and metadata->>'origem' = 'prazo_extra'
             and metadata->>'programacao' = 'automatica' and metadata ? 'excluir_em_antes';`),
    ).toBe("true");
  });

  it("a sincronização conta quem saiu por prazo separado de quem reativou", () => {
    expect(estado(ORG.saiPorPrazo)).toBe("programada");
    sincronizar(); // zera o que os casos anteriores reativaram
    prazo(ORG.saiPorPrazo, "now() + interval '5 days'");
    const r = JSON.parse(um(`select public.fn_exclusao_sincronizar(90);`)) as Record<string, number>;
    expect(r).toMatchObject({ canceladas_por_prazo: 1, canceladas_por_reativacao: 0 });
    expect(auditoria(ORG.saiPorPrazo, "org.deletion_cancelled", "prazo_extra")).toBe("1");
  });

  it("data refeita por prazo já vencido: audita a antiga e a nova", () => {
    expect(auditoria(ORG.semSincronizar, "org.deletion_scheduled", "prazo_extra")).toBe("1");
  });
});

describe("corridas, com duas sessões", () => {
  it("execução começa primeiro: o prazo espera e é recusado", async () => {
    vencerAvisada(ORG.corridaPrazo1);
    const r = await corrida(
      `select public.fn_exclusao_iniciar('${ORG.corridaPrazo1}', false);`,
      `select public.fn_billing_estender_carencia('${ORG.corridaPrazo1}', now() + interval '20 days', '${ADMIN}');`,
    );
    expect(r.a.saida).toContain("ok");
    expect(r.esperou).toBe(true);
    expect(r.b.erro).toMatch(/billing_carencia_exclusao_em_andamento/);
    expect(estado(ORG.corridaPrazo1)).toBe("executando");
  });

  it("prazo primeiro: a execução espera e não apaga nada", async () => {
    vencerAvisada(ORG.corridaPrazo2);
    const r = await corrida(
      `select public.fn_billing_estender_carencia('${ORG.corridaPrazo2}', now() + interval '20 days', '${ADMIN}');`,
      `select public.fn_exclusao_iniciar('${ORG.corridaPrazo2}', false);`,
    );
    expect(r.a.erro).toBe("");
    expect(r.esperou).toBe(true);
    expect(r.b.saida).toBe("exclusao_nao_programada");
    expect(existe(ORG.corridaPrazo2)).toBe(true);
  });

  it("pagamento primeiro: a execução da manual espera e não apaga nada", async () => {
    programar(ORG.corridaPago1, "now() - interval '1 hour'");
    const r = await corrida(
      `update public.billing_contracts set status = 'ativa' where organization_id = '${ORG.corridaPago1}';`,
      `select public.fn_exclusao_iniciar('${ORG.corridaPago1}', false);`,
    );
    expect(r.a.erro).toBe("");
    expect(r.esperou).toBe(true);
    expect(r.b.saida).toBe("exclusao_nao_programada");
    expect(existe(ORG.corridaPago1)).toBe(true);
  });

  it("execução da manual primeiro: o pagamento espera e é recusado (a barreira da 0964)", async () => {
    programar(ORG.corridaPago2, "now() - interval '1 hour'");
    const r = await corrida(
      `select public.fn_exclusao_iniciar('${ORG.corridaPago2}', false);`,
      `update public.billing_contracts set status = 'ativa' where organization_id = '${ORG.corridaPago2}';`,
    );
    expect(r.a.saida).toContain("ok");
    expect(r.esperou).toBe(true);
    expect(r.b.erro).toMatch(/billing_org_em_exclusao/);
  });

  it("o admin programa enquanto o pagamento entra: a programação não sobrevive", async () => {
    const r = await corrida(
      `select public.fn_exclusao_programar('${ORG.corridaPago3}', now() + interval '5 days', '${ADMIN}');`,
      `update public.billing_contracts set status = 'ativa' where organization_id = '${ORG.corridaPago3}';`,
    );
    expect(r.a.erro + r.b.erro).toBe("");
    expect(r.esperou).toBe(true);
    expect(estado(ORG.corridaPago3)).toBe("SEM");
  });

  it("prazo e sincronização ao mesmo tempo, nos dois sentidos: uma espera a outra, sem impasse", async () => {
    const dar = (dias: number) =>
      `select public.fn_billing_estender_carencia('${ORG.corridaSinc}', now() + interval '${dias} days', '${ADMIN}');`;
    for (const [a, b] of [[dar(20), "select public.fn_exclusao_sincronizar(90);"], ["select public.fn_exclusao_sincronizar(90);", dar(30)]] as const) {
      const r = await corrida(a, b);
      expect(r.a.erro + r.b.erro).toBe("");
      expect(r.esperou).toBe(true);
      expect(estado(ORG.corridaSinc)).toBe("SEM");
    }
  });
});

describe("permissões das funções recriadas", () => {
  it("só service_role executa, e o search_path é fixo", () => {
    for (const f of [
      "fn_exclusao_candidatas()",
      "fn_exclusao_sincronizar(integer)",
      "fn_exclusao_pode_executar(uuid, boolean)",
      "fn_billing_estender_carencia(uuid, timestamptz, uuid)",
      "fn_exclusao_programar(uuid, timestamptz, uuid, boolean)",
      "fn_exclusao_data_da_manual(uuid, timestamptz)",
    ]) {
      const acl = (papel: string) => um(`select has_function_privilege('${papel}', 'public.${f}', 'execute')::text;`);
      expect([acl("anon"), acl("authenticated"), acl("service_role")]).toEqual(["false", "false", "true"]);
      expect(um(`select (prosecdef and 'search_path=public, pg_temp' = any(proconfig))::text from pg_proc where oid = 'public.${f}'::regprocedure;`)).toBe("true");
    }
  });

  it("agent_worker, quando existe, não executa a data da manual nem o programar", () => {
    expect(
      um(`select coalesce(bool_or(has_function_privilege(r.oid, f.oid, 'execute')), false)::text
            from pg_roles r, pg_proc f where r.rolname = 'agent_worker' and f.proname in ('fn_exclusao_data_da_manual', 'fn_exclusao_programar');`),
    ).toBe("false");
  });

  it("as funções de gatilho não são executáveis por anon nem authenticated", () => {
    for (const f of ["fn_billing_contracts_barra_reativacao_em_exclusao()", "fn_billing_contracts_prazo_com_exclusao_em_andamento()"]) {
      for (const papel of ["anon", "authenticated"]) {
        expect(um(`select has_function_privilege('${papel}', 'public.${f}', 'execute')::text;`)).toBe("false");
      }
    }
  });
});
