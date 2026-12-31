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
/** Redefinem, depois da 1322, funções dela: reaplicar a cadeia é aplicar as três. */
const SEGUINTES = [
  "supabase/migrations/20261222145100_1324_carteira_respeita_quem_assumiu.sql",
  "supabase/migrations/20261222145300_1326_funil_nasce_sem_responsavel.sql",
]
  .map((arquivo) => readFileSync(arquivo, "utf8"))
  .join("\n");
const semMoldura = (arquivo: string) =>
  readFileSync(arquivo, "utf8")
    .replace(/^\\set.*$/m, "")
    .replace(/^begin;$/m, "")
    .replace(/^commit;$/m, "");
const DESFAZER_1322 = semMoldura("hiperbold/desfazer/desfazer-1322.sql");
const DESFAZER_1324 = semMoldura("hiperbold/desfazer/desfazer-1324.sql");
const DESFAZER_1326 = semMoldura("hiperbold/desfazer/desfazer-1326.sql");
/** A ordem que os arquivos cobram: primeiro a 1326 e a 1324, depois a 1322. */
const DESFAZER = `${DESFAZER_1326}\n${DESFAZER_1324}\n${DESFAZER_1322}`;

/** O bloco ANTIGO do baseline que adota tipo sem dono, tirado do arquivo que o cliente aplica. */
const BASELINE = readFileSync("supabase/baseline.sql", "utf8");
const inicioDaAdocao = BASELINE.indexOf("update public.calendar_event_types t\n   set default_owner_user_id");
const ADOCAO = BASELINE.slice(inicioDaAdocao, BASELINE.indexOf(";", BASELINE.indexOf("and exists", inicioDaAdocao)) + 1);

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
  it("desfazer tira tudo o que a migration pôs, e reaplicar devolve o mesmo banco", () => {
    // A impressão digital é o texto de cada função que a migration define, mais a coluna e os gatilhos dela.
    const nomes = [...new Set([...MIGRATION.matchAll(/create or replace function public\.(\w+)/gi)].map((m) => `'${m[1]}'`))].join(",");
    const foto = (rotulo: string) => `
      select 'SONDA|${rotulo}|' || string_agg(p.oid::regprocedure::text || ' ' || md5(pg_get_functiondef(p.oid)) || ' ' || coalesce(p.proacl::text,'') , ' ; ' order by p.oid::regprocedure::text)
        from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in (${nomes});
      select 'SONDA|${rotulo}|coluna=' || (select count(*) from information_schema.columns where table_schema='public' and column_name='recebe_atendimento')
        || '|gatilhos=' || (select count(*) from pg_trigger where tgname in ('trg_routing_recebe_atendimento','trg_user_orgs_recebe_atendimento'))
        || '|citam=' || (select count(*) from pg_proc p where p.pronamespace='public'::regnamespace and p.prosrc ~ 'recebe_atendimento|fn_pode_receber_atendimento');`;
    const l = prova(`${foto("a")} ${DESFAZER} ${foto("d")} ${MIGRATION} ${SEGUINTES} ${foto("b")}`);
    const de = (r: string) => l.filter((x) => x.startsWith(`${r}|`)).map((x) => x.slice(2));
    expect(de("b")).toEqual(de("a"));
    expect(de("d")[0]).not.toBe(de("a")[0]);
    expect(de("d")[1]).toBe("coluna=0|gatilhos=0|citam=0");
  });

  it("fora de ordem, cada arquivo para antes de mexer em algo", () => {
    expect(erro(DESFAZER_1322)).toContain("rode antes o desfazer-1324.sql");
    // Só o corpo da 1324 em vigor, sem a função nova: ainda é a 1324.
    expect(
      erro(`drop function public.fn_carteira_vazia_ao_destinatario(uuid,uuid,uuid); ${DESFAZER_1322}`),
    ).toContain("rode antes o desfazer-1324.sql");
    // A 1326 em vigor (a marca dela no corpo da função) também para o arquivo, mesmo com a 1324 já desfeita.
    expect(
      erro(`${DESFAZER_1324}\n${DESFAZER_1322}`),
    ).toContain("rode antes o desfazer-1326.sql");
    expect(erro(`${DESFAZER} ${DESFAZER_1324}`)).toContain("A 1322 já foi desfeita");
    expect(erro(`${DESFAZER} ${SEGUINTES}`)).toContain("aplique a 1322 antes da 1324");
  });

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

  it("reatribuir a ela o que já é dela não falha por causa da conversa do outro número, que fica onde está", () => {
    const CANAL2 = "a1322000-0000-4000-8000-0000000000d2";
    const CONVERSA2 = "a1322000-0000-4000-8000-0000000000b2";
    const corpo = (desliga: string) => `
      insert into public.channel_sessions(id,organization_id,waha_session_name,status,webhook_secret_encrypted)
        values ('${CANAL2}','${ORG}','inv2-1322','WORKING','x'::bytea);
      insert into public.conversations(id,organization_id,contact_id,channel_session_id,status,bot_silenced_until)
        values ('${CONVERSA2}','${ORG}','${CONTATO}','${CANAL2}','open','infinity');
      ${assume(ADM)}
      ${COMO(ADM)}
      select public.fn_set_channel_routing('${ORG}','${CANAL}',array['${ATE}']::uuid[],false,null,null);
      select public.fn_set_channel_routing('${ORG}','${CANAL2}',array['${ADM}']::uuid[],false,null,null);
      reset role;
      ${desliga} ${assume(ADM)}
      select 'SONDA|' || string_agg(coalesce(assigned_to_user_id::text,'fila'), '|' order by id)
        from public.conversations where organization_id='${ORG}';`;
    expect(prova(corpo(""))).toEqual([`${ADM}|${ADM}`]);
    expect(prova(corpo(DESLIGA))).toEqual([`${ADM}|fila`]);
  });

  it("respondeu sem assumir: a conversa sem dono e calada fica na fila, e a equipe a enxerga", () => {
    const l = prova(`${DESLIGA}
      ${COMO(ADM)}
      update public.conversations set bot_silenced_until='infinity', last_handoff_reason='Automático pausado pelo atendente',
        bot_paused_at=now() where id='${CONVERSA}' and assigned_to_user_id is null;
      reset role;
      ${COMO(ATE)}
      select 'SONDA|' || public.comando_da_conversa(c) || '|' || coalesce(c.assigned_to_user_id::text,'sem dono')
        from public.conversations c where c.id='${CONVERSA}';`);
    expect(l).toEqual(["aguardando|sem dono"]);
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

  it("tipo sem responsável: o bloco antigo do baseline adota só para quem recebe e não troca quem já está", () => {
    expect(ADOCAO).toContain("membro_da_agencia");
    const TIPO2 = "a1322000-0000-4000-8000-0000000000b8";
    const zera = `update public.calendar_event_types set default_owner_user_id=null where id='${TIPO}';`;
    const dono = (r: string) =>
      `select 'SONDA|${r}=' || coalesce(default_owner_user_id::text,'sem') from public.calendar_event_types where id='${TIPO}';`;
    const l = prova(`
      update public.user_organizations set created_at=now()-interval '1 day' where user_id='${ADM}' and organization_id='${ORG}';
      insert into public.calendar_event_types(id,organization_id,name,slug,duration_minutes,default_owner_user_id) values
        ('${TIPO}','${ORG}','Visita','visita-1322',30,null),('${TIPO2}','${ORG}','Antigo','antigo-1322',30,'${ADM}');
      ${zera} ${ADOCAO} ${dono("todos recebem")}
      ${DESLIGA} ${zera} ${ADOCAO} ${dono("adm desligado")}
      select 'SONDA|já tinha=' || default_owner_user_id from public.calendar_event_types where id='${TIPO2}';
      update public.user_organizations set recebe_atendimento=false where organization_id='${ORG}';
      ${zera} ${ADOCAO} ${dono("ninguém recebe")}
      ${DESFAZER}
      update public.user_organizations set membro_da_agencia=true where user_id='${ADM}' and organization_id='${ORG}';
      ${zera} ${ADOCAO} ${dono("antes da coluna")}`);
    expect(l).toEqual([
      `todos recebem=${ADM}`,
      `adm desligado=${ATE}`,
      `já tinha=${ADM}`,
      "ninguém recebe=sem",
      `antes da coluna=${ATE}`,
    ]);
  });

  it("serviço da agenda: profissional desligado não entra, e quem já estava continua ao salvar", () => {
    const configura = (pessoas: string[]) => `
      select public.fn_calendar_service_configure('${ORG}','{"type":"user","id":"${ADM}"}'::jsonb, jsonb_build_object(
        'event_type_id','${TIPO}','expected_revision',(select service_revision from public.calendar_event_types where id='${TIPO}'),
        'service_enabled',true,'is_active',true,'booking_mode','individual','service_timezone','America/Sao_Paulo',
        'service_publication_mode','none','professionals','${JSON.stringify(pessoas)}'::jsonb,'resources','[]'::jsonb,'calendar_sources','[]'::jsonb,
        'schedule','[{"weekday":2,"timing_kind":"fixed","start_minute":840,"capacity_rule":"inherit"}]'::jsonb));`;
    const tipo = `insert into public.calendar_event_types(id,organization_id,name,slug,duration_minutes) values ('${TIPO}','${ORG}','Serviço','servico-1322',30);`;
    expect(erro(`${tipo} ${DESLIGA} ${configura([ATE, ADM])}`)).toContain("service_professional_unavailable");
    const l = prova(`${tipo} ${configura([ADM])} ${DESLIGA} ${configura([ADM, ATE])}
      select 'SONDA|' || string_agg(user_id::text,',' order by position) from public.calendar_service_professionals where event_type_id='${TIPO}';`);
    expect(l).toEqual([`${ADM},${ATE}`]);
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
