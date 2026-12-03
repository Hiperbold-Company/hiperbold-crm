import { describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

/**
 * Migration 1096: o vínculo da tarefa com o fluxo (`crm_tasks.followup_enrollment_id` e
 * `followup_node_id`, criados na 1087) só é gravado pelo SERVIDOR, e a execução apontada é da MESMA
 * organização. Provado no Postgres real, nas sessões que o PostgREST usa:
 *
 *   1. a sessão `authenticated` (aqui, o admin, que a RLS deixa gravar qualquer tarefa da organização)
 *      NÃO insere tarefa com o vínculo e NÃO muda o vínculo de uma tarefa existente (42501) — com o
 *      controle, na mesma sessão, de que ela insere e edita tarefa sem mexer no vínculo (o 42501 não é
 *      a RLS);
 *   2. execução de OUTRA organização é recusada (23503) mesmo para o servidor, que não passa pela RLS;
 *   3. `service_role` e a conexão direta gravam o vínculo;
 *   4. apagar a execução continua anulando o vínculo (`on delete set null` passa pelos dois gatilhos).
 *
 * Roda via `pnpm test:db tests/invariants/vinculo-da-tarefa-do-fluxo-so-pelo-servidor.test.ts`.
 */

const MARCA = "SONDA|";
const U = (n: number) => `1096a000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = U(1);
const OUTRA = U(2);
const ADMIN = U(3);
const CONTATO = U(10);
const CONTATO_OUTRA = U(11);
const VERSAO = U(20);
const VERSAO_OUTRA = U(21);
const PONTEIRO = U(30);
const PONTEIRO_OUTRA = U(31);
const EXECUCAO = U(40);
const EXECUCAO_OUTRA = U(41);
const TAREFA = U(50);
const MENSAGEM = "o vínculo da tarefa com o fluxo só pode ser gravado pelo servidor";

function linhasMarcadas(saida: string): string[] {
  return saida
    .split("\n")
    .filter((l) => l.startsWith(MARCA))
    .map((l) => l.slice(MARCA.length));
}
const servidor = (corpo: string) => linhasMarcadas(sql(corpo));
const comoAdmin = `set role authenticated;\nselect set_config('request.jwt.claims', '{"sub":"${ADMIN}","aal":"aal1"}', false);`;
const comoAnon = `set role anon;\nselect set_config('request.jwt.claims', '{"role":"anon"}', false);`;
const comoServico = `set role service_role;\nselect set_config('request.jwt.claims', '{"role":"service_role"}', false);`;

function erroDe(script: string): string | null {
  try {
    sql(script);
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

const fixture = `
  insert into public.organizations (id, slug, legal_name, display_name) values
    ('${ORG}', 'i1096-a', 'i1096 A LTDA', 'i1096 A'),
    ('${OUTRA}', 'i1096-b', 'i1096 B LTDA', 'i1096 B')
    on conflict (id) do nothing;
  insert into auth.users (id, email) values ('${ADMIN}', 'admin-i1096@invariant.test') on conflict (id) do nothing;
  insert into public.user_organizations (user_id, organization_id, role, accepted_at)
    values ('${ADMIN}', '${ORG}', 'admin', now()) on conflict do nothing;
  insert into public.contacts (id, organization_id, name) values
    ('${CONTATO}', '${ORG}', 'Contato 1096'),
    ('${CONTATO_OUTRA}', '${OUTRA}', 'Contato 1096 B')
    on conflict (id) do nothing;
  insert into public.followup_flow_versions (id, organization_id, graph) values
    ('${VERSAO}', '${ORG}', '{}'),
    ('${VERSAO_OUTRA}', '${OUTRA}', '{}')
    on conflict (id) do nothing;
  insert into public.followup_flow_pointers (id, organization_id, name, active_version_id) values
    ('${PONTEIRO}', '${ORG}', 'Fluxo 1096', '${VERSAO}'),
    ('${PONTEIRO_OUTRA}', '${OUTRA}', 'Fluxo 1096 B', '${VERSAO_OUTRA}')
    on conflict (id) do nothing;
  insert into public.followup_enrollments (id, organization_id, pointer_id, version_id, contact_id, current_node_id, status) values
    ('${EXECUCAO}', '${ORG}', '${PONTEIRO}', '${VERSAO}', '${CONTATO}', 'c', 'active'),
    ('${EXECUCAO_OUTRA}', '${OUTRA}', '${PONTEIRO_OUTRA}', '${VERSAO_OUTRA}', '${CONTATO_OUTRA}', 'c', 'active')
    on conflict (id) do nothing;
`;

/** A tarefa como o servidor a cria pelo nó `internal_task` (conexão direta). */
const tarefaDoServidor = `
  insert into public.crm_tasks (id, organization_id, title, status, contact_id, followup_enrollment_id, followup_node_id)
    values ('${TAREFA}', '${ORG}', 'Ligar 1096', 'pending', '${CONTATO}', '${EXECUCAO}', 'ligar');
`;

const ESTADO = `select '${MARCA}' || coalesce(followup_enrollment_id::text, 'nulo') || '|' || coalesce(followup_node_id, 'nulo') || '|' || status || '|' || title
  from public.crm_tasks where id = '${TAREFA}';`;

describe("1096: setup", () => {
  it("o gatilho invoker cobre as duas colunas, sem EXECUTE para anon/authenticated; o de vínculos cobre a execução", () => {
    const linhas = servidor(`
      select '${MARCA}' || t.tgname || '|' || p.prosecdef::text
        || '|' || has_function_privilege('anon', p.oid, 'execute')::text
        || '|' || has_function_privilege('authenticated', p.oid, 'execute')::text
        || '|' || (pg_get_triggerdef(t.oid) like '%followup_enrollment_id%')::text
        from pg_trigger t join pg_proc p on p.oid = t.tgfoid
       where t.tgrelid = 'public.crm_tasks'::regclass
         and t.tgname in ('trg_crm_tasks_vinculo_do_fluxo_so_pelo_servidor', 'trg_crm_tasks_vinculos_da_organizacao')
       order by t.tgname;
    `);
    expect(linhas).toEqual([
      "trg_crm_tasks_vinculo_do_fluxo_so_pelo_servidor|false|false|false|true",
      "trg_crm_tasks_vinculos_da_organizacao|true|false|false|true",
    ]);
  });

  it("o índice pelo campo existe para o on delete set null", () => {
    const linhas = servidor(`
      select '${MARCA}' || (indexdef like '%(followup_enrollment_id)%')::text
        from pg_indexes where schemaname = 'public' and indexname = 'crm_tasks_followup_enrollment_id_idx';
    `);
    expect(linhas).toEqual(["true"]);
  });
});

describe("1096: a sessão do PostgREST não grava o vínculo", () => {
  it.each([
    ["followup_enrollment_id", `'${EXECUCAO}', null`],
    ["followup_node_id", `null, 'ligar'`],
    ["os dois (tarefa done forjada no futuro)", `'${EXECUCAO}', 'ligar'`],
  ])("INSERT com %s é recusado com 42501", (_nome, valores) => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${comoAdmin}
      insert into public.crm_tasks (organization_id, title, status, created_at, followup_enrollment_id, followup_node_id)
        values ('${ORG}', 'forjada', 'done', now() + interval '10 years', ${valores});
      rollback;
    `);
    expect(erro, `a sessão inseriu ${_nome}`).not.toBeNull();
    expect(erro).toContain(MENSAGEM);
  });

  it.each([
    ["followup_enrollment_id", `followup_enrollment_id = null`],
    ["followup_node_id", `followup_node_id = 'outro'`],
  ])("UPDATE de %s é recusado com 42501", (_nome, atribuicao) => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${tarefaDoServidor}
      ${comoAdmin}
      update public.crm_tasks set ${atribuicao} where id = '${TAREFA}';
      rollback;
    `);
    expect(erro, `a sessão mudou ${atribuicao}`).not.toBeNull();
    expect(erro).toContain(MENSAGEM);
  });

  it("anon também é recusado", () => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${comoAnon}
      insert into public.crm_tasks (organization_id, title, followup_enrollment_id, followup_node_id)
        values ('${ORG}', 'forjada', '${EXECUCAO}', 'ligar');
      rollback;
    `);
    expect(erro).not.toBeNull();
  });

  it("controle: na MESMA sessão o admin insere tarefa sem vínculo, conclui a do fluxo e reenvia o mesmo vínculo", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${tarefaDoServidor}
      ${comoAdmin}
      with i as (insert into public.crm_tasks (organization_id, title) values ('${ORG}', 'sem vínculo') returning 1)
      select '${MARCA}inseriu|' || count(*) from i;
      with u as (update public.crm_tasks set status = 'done', title = 'Liguei' where id = '${TAREFA}' returning 1)
      select '${MARCA}concluiu|' || count(*) from u;
      with u as (update public.crm_tasks set followup_enrollment_id = followup_enrollment_id, followup_node_id = followup_node_id where id = '${TAREFA}' returning 1)
      select '${MARCA}mesmo_valor|' || count(*) from u;
      reset role;
      ${ESTADO}
      rollback;
    `);
    expect(linhas).toEqual(["inseriu|1", "concluiu|1", "mesmo_valor|1", `${EXECUCAO}|ligar|done|Liguei`]);
  });
});

describe("1096: a execução apontada é da mesma organização", () => {
  it("o servidor (conexão direta) não aponta tarefa para execução de OUTRA organização (23503)", () => {
    const erro = erroDe(`
      begin;
      ${fixture}
      insert into public.crm_tasks (organization_id, title, followup_enrollment_id, followup_node_id)
        values ('${ORG}', 'cruzada', '${EXECUCAO_OUTRA}', 'ligar');
      rollback;
    `);
    expect(erro).not.toBeNull();
    expect(erro).toContain("Registro vinculado não encontrado");
  });

  it("service_role também não, nem por UPDATE", () => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${tarefaDoServidor}
      ${comoServico}
      update public.crm_tasks set followup_enrollment_id = '${EXECUCAO_OUTRA}' where id = '${TAREFA}';
      rollback;
    `);
    expect(erro).not.toBeNull();
    expect(erro).toContain("Registro vinculado não encontrado");
  });
});

describe("1096: o servidor grava o vínculo", () => {
  it("a conexão direta insere a tarefa com o vínculo", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${tarefaDoServidor}
      ${ESTADO}
      rollback;
    `);
    expect(linhas).toEqual([`${EXECUCAO}|ligar|pending|Ligar 1096`]);
  });

  it("service_role insere e muda o vínculo", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${comoServico}
      insert into public.crm_tasks (id, organization_id, title, status, followup_enrollment_id, followup_node_id)
        values ('${TAREFA}', '${ORG}', 'Ligar 1096', 'pending', '${EXECUCAO}', 'ligar');
      update public.crm_tasks set followup_node_id = 'ligar-2' where id = '${TAREFA}';
      reset role;
      ${ESTADO}
      rollback;
    `);
    expect(linhas).toEqual([`${EXECUCAO}|ligar-2|pending|Ligar 1096`]);
  });

  it("apagar a execução anula o vínculo e preserva a tarefa", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${tarefaDoServidor}
      delete from public.followup_enrollments where id = '${EXECUCAO}';
      ${ESTADO}
      rollback;
    `);
    expect(linhas).toEqual(["nulo|ligar|pending|Ligar 1096"]);
  });

  it("apagar a execução pela sessão `authenticated` também anula o vínculo (a ação do FK não é a sessão)", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${tarefaDoServidor}
      ${comoAdmin}
      with d as (delete from public.followup_enrollments where id = '${EXECUCAO}' returning 1)
      select '${MARCA}apagou|' || count(*) from d;
      reset role;
      ${ESTADO}
      rollback;
    `);
    expect(linhas).toEqual(["apagou|1", "nulo|ligar|pending|Ligar 1096"]);
  });
});
