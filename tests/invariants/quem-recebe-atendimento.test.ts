import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

/**
 * Quem recebe atendimento (migration 1322, fork Hiperbold, pedido do dono do produto).
 *
 * Quem administra a conta do cliente usa o CRM com o papel dela, mas nada NOVO fica no nome dela. O que já
 * estava continua, e segue editável. Cada caso roda numa transação que termina em `rollback`.
 */

const MARCA = "SONDA|";
const ORG = "a1322000-0000-4000-8000-0000000000a1";
const ORG2 = "a1322000-0000-4000-8000-0000000000a2";
const ADM = "a1322000-0000-4000-8000-000000000001"; // administra, não atende
const ATE = "a1322000-0000-4000-8000-000000000002"; // atende
const CONTATO = "a1322000-0000-4000-8000-0000000000c1";
const CONTATO2 = "a1322000-0000-4000-8000-0000000000c2";
const FUNIL = "a1322000-0000-4000-8000-0000000000f1";
const ETAPA = "a1322000-0000-4000-8000-0000000000e1";
const CANAL = "a1322000-0000-4000-8000-0000000000d1";
const CONVERSA = "a1322000-0000-4000-8000-0000000000b1";
const TIPO = "a1322000-0000-4000-8000-0000000000b9";
const LEAD = "a1322000-0000-4000-8000-0000000000ba";
const REGRA = "a1322000-0000-4000-8000-0000000000bb";

const MIGRATION = readFileSync(
  "supabase/migrations/20261222124900_1322_quem_recebe_atendimento.sql",
  "utf8",
);
const DESFAZER = readFileSync("hiperbold/desfazer/desfazer-1322.sql", "utf8")
  .replace(/^\\set.*$/m, "")
  .replace(/^begin;$/m, "")
  .replace(/^commit;$/m, "");

const SEMENTE = `
  begin;
  insert into auth.users(id,email) values ('${ADM}','adm-1322@invariant.test'),('${ATE}','ate-1322@invariant.test');
  insert into public.organizations(id,slug,legal_name,display_name) values
    ('${ORG}','org-1322','Org','Org'),('${ORG2}','org2-1322','Org2','Org2');
  insert into public.user_organizations(user_id,organization_id,role,accepted_at) values
    ('${ADM}','${ORG}','admin',now()),('${ATE}','${ORG}','agent',now()),('${ADM}','${ORG2}','admin',now());
  insert into public.contacts(id,organization_id,name,phone_number) values
    ('${CONTATO}','${ORG}','Cliente','+5511913220001'),('${CONTATO2}','${ORG}','Outro','+5511913220002');
  insert into public.crm_pipelines(id,organization_id,name,slug) values ('${FUNIL}','${ORG}','Funil','funil-1322');
  insert into public.crm_stages(id,organization_id,pipeline_id,name,slug,position)
    values ('${ETAPA}','${ORG}','${FUNIL}','Entrada','entrada-1322',1000);
  insert into public.channel_sessions(id,organization_id,waha_session_name,status,webhook_secret_encrypted)
    values ('${CANAL}','${ORG}','inv-1322','WORKING','x'::bytea);
  insert into public.conversations(id,organization_id,contact_id,channel_session_id,status)
    values ('${CONVERSA}','${ORG}','${CONTATO}','${CANAL}','open');
  insert into public.attendant_availability(user_id,organization_id,is_available,capacity)
    values ('${ADM}','${ORG}',true,10),('${ATE}','${ORG}',true,10)
    on conflict (user_id,organization_id) do update set is_available=true, capacity=10;
`;
const DESLIGA = `update public.user_organizations set recebe_atendimento=false where user_id='${ADM}' and organization_id='${ORG}';`;
const RELIGA = `update public.user_organizations set recebe_atendimento=true where user_id='${ADM}' and organization_id='${ORG}';`;
const COMO = (u: string) =>
  `set role authenticated;\nselect set_config('request.jwt.claims','{"sub":"${u}"}',true);`;
const NEGOCIO = (id: string, contato: string, dono: string | null) => `
  insert into public.crm_leads(id,organization_id,pipeline_id,stage_id,contact_id,title,status,owner_user_id,owner_kind,position_in_stage)
  values ('${id}','${ORG}','${FUNIL}','${ETAPA}','${contato}','Negócio','open',${dono ? `'${dono}','user'` : "null,null"},1000);`;

function prova(corpo: string): string[] {
  return sql(`${SEMENTE}\n${corpo}\nreset role;\nrollback;`)
    .split("\n")
    .filter((l) => l.startsWith(MARCA))
    .map((l) => l.slice(MARCA.length));
}
function erro(corpo: string): string {
  try {
    sql(`${SEMENTE}\n${corpo}\nreset role;\nrollback;`);
  } catch (e) {
    return motivoDoErro(e);
  }
  return "";
}

describe("quem recebe atendimento: a marca", () => {
  it("o backfill desliga só a agência, e reaplicar não desfaz quem religou à mão", () => {
    const l = prova(`
      ${DESFAZER}
      update public.user_organizations set membro_da_agencia=true where user_id='${ADM}' and organization_id='${ORG}';
      ${MIGRATION}
      select 'SONDA|1|' || string_agg(recebe_atendimento::text, ',' order by user_id)
        from public.user_organizations where organization_id='${ORG}';
      ${RELIGA}
      ${MIGRATION}
      select 'SONDA|2|' || string_agg(recebe_atendimento::text, ',' order by user_id)
        from public.user_organizations where organization_id='${ORG}';
    `);
    expect(l).toEqual(["1|false,true", "2|true,true"]);
  });

  it("marcar como agência desliga, tirar da agência religa, e vínculo novo da agência nasce desligado", () => {
    const l = prova(`
      update public.user_organizations set membro_da_agencia=true where user_id='${ADM}' and organization_id='${ORG}';
      select 'SONDA|marcado=' || recebe_atendimento from public.user_organizations where user_id='${ADM}' and organization_id='${ORG}';
      ${RELIGA}
      update public.user_organizations set role='admin', updated_at=now() where user_id='${ADM}' and organization_id='${ORG}';
      select 'SONDA|religado=' || recebe_atendimento from public.user_organizations where user_id='${ADM}' and organization_id='${ORG}';
      update public.user_organizations set membro_da_agencia=false where user_id='${ADM}' and organization_id='${ORG}';
      select 'SONDA|tirado=' || recebe_atendimento from public.user_organizations where user_id='${ADM}' and organization_id='${ORG}';
      insert into public.user_organizations(user_id,organization_id,role,accepted_at,membro_da_agencia)
        values ('${ATE}','${ORG2}','admin',now(),true);
      select 'SONDA|novo=' || recebe_atendimento from public.user_organizations where user_id='${ATE}' and organization_id='${ORG2}';
    `);
    expect(l).toEqual(["marcado=false", "religado=true", "tirado=true", "novo=false"]);
  });

  it("a sessão não grava a marca, nem o administrador", () => {
    expect(erro(`${COMO(ADM)} ${DESLIGA}`)).toMatch(/só pode ser gravado pelo servidor/);
    expect(erro(`${DESLIGA} ${COMO(ADM)} ${RELIGA}`)).toMatch(/só pode ser gravado pelo servidor/);
  });

  it("isolamento: desligar numa empresa não muda a outra", () => {
    const l = prova(`${DESLIGA}
      select 'SONDA|' || public.fn_pode_receber_atendimento('${ORG}','${ADM}') || '|'
        || public.fn_pode_receber_atendimento('${ORG2}','${ADM}') || '|'
        || public.fn_pode_receber_atendimento('${ORG2}','${ATE}');`);
    expect(l).toEqual(["false|true|false"]);
  });

  it("a pessoa mantém o acesso do papel dela", () => {
    const l = prova(`${DESLIGA} ${COMO(ADM)}
      select 'SONDA|' || public.fn_role_at_least('${ORG}','admin') || '|' || count(*) from public.conversations where id='${CONVERSA}';`);
    expect(l).toEqual(["true|1"]);
  });
});

describe("quem recebe atendimento: conversa", () => {
  const assume = (quem: string) =>
    `select public.fn_conversation_assign('${ORG}','${CONVERSA}','${quem}','claim',null,false);`;

  it("recusa a conversa nova e aceita quem atende", () => {
    expect(erro(`${DESLIGA} ${assume(ADM)}`)).toContain("assignee_not_eligible_member");
    const l = prova(`${DESLIGA} ${assume(ATE)}
      select 'SONDA|' || (assigned_to_user_id='${ATE}') from public.conversations where id='${CONVERSA}';`);
    expect(l).toEqual(["true"]);
  });

  it("o que já é dela continua: reatribuir a ela mesma passa, e transferir para outra pessoa também", () => {
    const l = prova(`${assume(ADM)} ${DESLIGA} ${assume(ADM)}
      select 'SONDA|' || (assigned_to_user_id='${ADM}') from public.conversations where id='${CONVERSA}';
      ${assume(ATE)}
      select 'SONDA|' || (assigned_to_user_id='${ATE}') from public.conversations where id='${CONVERSA}';`);
    expect(l).toEqual(["true", "true"]);
  });

  it("a distribuição automática passa para o próximo, sem erro", () => {
    const l = prova(`${DESLIGA}
      select 'SONDA|' || public.fn_channel_routing_claim('${ORG}','${CONVERSA}','${CANAL}','${ADM}');
      select 'SONDA|' || public.fn_channel_routing_claim('${ORG}','${CONVERSA}','${CANAL}','${ATE}');`);
    expect(l).toEqual(["candidate_revoked", "assigned"]);
  });

  it("cliente que volta depois de encerrada: a mensagem entra e a conversa vai para a fila", () => {
    const corpo = (desliga: string) => `
      update public.organizations set settings='{"routing":{"conversation_stays_with_attendant":true}}'::jsonb where id='${ORG}';
      ${assume(ADM)}
      update public.conversations set status='closed' where id='${CONVERSA}';
      ${desliga}
      insert into public.messages(organization_id,conversation_id,contact_id,channel_session_id,direction,type,body,status,sent_at)
        values ('${ORG}','${CONVERSA}','${CONTATO}','${CANAL}','inbound','text','voltei','delivered',clock_timestamp()+interval '1 second');
      select 'SONDA|' || coalesce(assigned_to_user_id::text,'fila') || '|' || (status in ('closed'))
        from public.conversations where id='${CONVERSA}';`;
    expect(prova(corpo(""))).toEqual([`${ADM}|false`]);
    expect(prova(corpo(DESLIGA))).toEqual(["fila|false"]);
  });
});

describe("quem recebe atendimento: negócio, carteira e tarefa", () => {
  it("negócio novo nasce sem dono; o antigo segue editável; o servidor não consegue passar para ela", () => {
    const l = prova(`
      ${NEGOCIO(LEAD, CONTATO, ADM)}
      ${DESLIGA}
      update public.crm_leads set title='Editado', owner_user_id='${ADM}' where id='${LEAD}';
      select 'SONDA|antigo=' || title || '|' || (owner_user_id='${ADM}') from public.crm_leads where id='${LEAD}';
      update public.crm_leads set owner_user_id='${ATE}' where id='${LEAD}';
      update public.crm_leads set owner_user_id='${ADM}' where id='${LEAD}';
      select 'SONDA|troca=' || (owner_user_id='${ATE}') from public.crm_leads where id='${LEAD}';
      ${NEGOCIO(REGRA, CONTATO2, ADM)}
      select 'SONDA|novo=' || coalesce(owner_user_id::text,'sem') || '|' || coalesce(owner_kind,'sem') from public.crm_leads where id='${REGRA}';
    `);
    expect(l).toEqual(["antigo=Editado|true", "troca=true", "novo=sem|sem"]);
  });

  it("a sessão que passa o negócio para ela recebe recusa", () => {
    expect(
      erro(`${NEGOCIO(LEAD, CONTATO, ATE)} ${DESLIGA} ${COMO(ADM)}
        update public.crm_leads set owner_user_id='${ADM}' where id='${LEAD}';`),
    ).toContain("não recebe atendimento");
  });

  it("carteira: recusa a nova, mantém a antiga e o negócio do cliente dela nasce sem dono", () => {
    const define = (dono: string) =>
      `select public.fn_definir_carteira_do_cliente('${ORG}','${ADM}','${CONTATO}','${dono}','manual');`;
    expect(erro(`${DESLIGA} ${define(ADM)}`)).toContain("carteira_dono_invalido");
    const l = prova(`${define(ADM)} ${DESLIGA} ${define(ADM)}
      select 'SONDA|carteira=' || (carteira_user_id='${ADM}') from public.contacts where id='${CONTATO}';
      ${NEGOCIO(LEAD, CONTATO, null)}
      select 'SONDA|negocio=' || coalesce(owner_user_id::text,'sem') from public.crm_leads where id='${LEAD}';
      select 'SONDA|vazia=' || coalesce(public.fn_assumir_carteira_vazia('${ORG}','${ADM}','${CONTATO2}')::text,'sem');`);
    expect(l).toEqual(["carteira=true", "negocio=sem", "vazia=sem"]);
  });

  it("tarefa nova nasce sem responsável, troca mantém o anterior e a antiga continua editável", () => {
    const l = prova(`
      insert into public.crm_tasks(organization_id,title,assigned_to,created_by) values
        ('${ORG}','antiga','${ADM}','${ADM}'),('${ORG}','do-colega','${ATE}','${ADM}');
      ${DESLIGA}
      insert into public.crm_tasks(organization_id,title,assigned_to,created_by) values ('${ORG}','nova','${ADM}','${ADM}');
      update public.crm_tasks set priority='high', assigned_to='${ADM}' where organization_id='${ORG}' and title='antiga';
      update public.crm_tasks set assigned_to='${ADM}' where organization_id='${ORG}' and title='do-colega';
      select 'SONDA|' || title || '=' || coalesce(assigned_to::text,'sem') from public.crm_tasks where organization_id='${ORG}' order by title;`);
    expect(l).toEqual([`antiga=${ADM}`, `do-colega=${ATE}`, "nova=sem"]);
  });

  it("rodízio da automação pula a pessoa", () => {
    const l = prova(`
      ${DESLIGA}
      insert into public.automation_rules(id,organization_id,name,trigger_event,actions,is_active) values
        ('${REGRA}','${ORG}','Rodízio','lead.created',
         '[{"type":"assign_owner","config":{"modo":"rodizio","fila":[{"user_id":"${ADM}"},{"user_id":"${ATE}"}]}}]'::jsonb,true);
      ${NEGOCIO(LEAD, CONTATO, null)}
      select 'SONDA|' || (public.fn_automation_rodizio_atribuir('${ORG}','${REGRA}','${LEAD}')->>'user_id');`);
    expect(l).toEqual([ATE]);
  });
});

describe("quem recebe atendimento: conexão, canal e agenda", () => {
  it("dona da conexão: recusa a troca para ela, aceita editar a conexão que já era dela", () => {
    expect(
      erro(`${DESLIGA} update public.channel_sessions set owner_user_id='${ADM}' where id='${CANAL}';`),
    ).toContain("channel_owner_not_member");
    const l = prova(`update public.channel_sessions set owner_user_id='${ADM}' where id='${CANAL}'; ${DESLIGA}
      update public.channel_sessions set status='STOPPED', owner_user_id='${ADM}' where id='${CANAL}';
      select 'SONDA|' || (owner_user_id='${ADM}') from public.channel_sessions where id='${CANAL}';`);
    expect(l).toEqual(["true"]);
  });

  it("responsáveis do canal: quem já estava continua gravado ao salvar; quem não estava é recusado", () => {
    const salva = (users: string, padrao: string) =>
      `select public.fn_set_channel_routing('${ORG}','${CANAL}',array[${users}]::uuid[],false,null,${padrao});`;
    const l = prova(`${COMO(ADM)} ${salva(`'${ADM}'`, `'${ADM}'`)} reset role; ${DESLIGA} ${COMO(ADM)}
      ${salva(`'${ADM}','${ATE}'`, `'${ADM}'`)}
      reset role;
      select 'SONDA|' || count(*) from public.channel_routing_responsibles where organization_id='${ORG}';`);
    expect(l).toEqual(["2"]);
    expect(erro(`${DESLIGA} ${COMO(ADM)} ${salva(`'${ADM}'`, "null")}`)).toContain("routing_invalid_members");
    expect(erro(`${DESLIGA} ${COMO(ADM)} ${salva(`'${ATE}'`, `'${ADM}'`)}`)).toContain("routing_invalid_members");
  });

  it("agenda: não herda tipo sem responsável, o Calendly não escolhe a pessoa", () => {
    const l = prova(`
      ${DESLIGA}
      select 'SONDA|calendly=' || coalesce(public.fn_calendly_dono('${ORG}','adm-1322@invariant.test','${ADM}')::text,'sem');
      select 'SONDA|padrao=' || (public.fn_calendly_dono('${ORG}','adm-1322@invariant.test','${ATE}')='${ATE}');
      delete from public.user_organizations where organization_id='${ORG2}';
      insert into public.calendar_event_types(id,organization_id,name,slug,duration_minutes) values ('${TIPO}','${ORG2}','Visita','visita-1322',30);
      insert into public.user_organizations(user_id,organization_id,role,accepted_at,membro_da_agencia) values ('${ADM}','${ORG2}','admin',now(),true);
      select 'SONDA|agencia=' || coalesce(default_owner_user_id::text,'sem') from public.calendar_event_types where id='${TIPO}';
      insert into public.user_organizations(user_id,organization_id,role,accepted_at) values ('${ATE}','${ORG2}','admin',now());
      select 'SONDA|cliente=' || (default_owner_user_id='${ATE}') from public.calendar_event_types where id='${TIPO}';`);
    expect(l).toEqual(["calendly=sem", "padrao=true", "agencia=sem", "cliente=true"]);
  });

  it("serviço da agenda: sem vaga nova para ela, mas o compromisso antigo pode ser remarcado", () => {
    const l = prova(`
      update public.attendant_availability set schedule=
        '{"timezone":"UTC","windows":[{"dow":1,"start":"08:00","end":"18:00"}]}'::jsonb
        where user_id='${ADM}' and organization_id='${ORG}';
      insert into public.calendar_appointments(id,organization_id,title,starts_at,ends_at,owner_user_id)
        values ('${TIPO}','${ORG}','Visita','2031-01-06 09:00+00','2031-01-06 10:00+00','${ADM}');
      select 'SONDA|ligada=' || public.fn_calendar_service_person_available('${ORG}','${ADM}','2031-01-06 11:00+00','2031-01-06 12:00+00');
      ${DESLIGA}
      select 'SONDA|nova=' || public.fn_calendar_service_person_available('${ORG}','${ADM}','2031-01-06 11:00+00','2031-01-06 12:00+00');
      select 'SONDA|remarca=' || public.fn_calendar_service_person_available('${ORG}','${ADM}','2031-01-06 11:00+00','2031-01-06 12:00+00','${TIPO}');`);
    expect(l).toEqual(["ligada=true", "nova=false", "remarca=true"]);
  });
});
