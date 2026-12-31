import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { sql } from "./psql-transporte";

/**
 * "Negócio novo entra sem responsável", por funil (migration 1326, fork Hiperbold).
 *
 * A chave `crm_pipelines.settings.nasce_sem_responsavel` só desliga a herança da carteira no NASCIMENTO.
 * A carteira do contato nunca muda, e toda ação explícita segue dando dono. Cada caso roda numa transação
 * que termina em `rollback`.
 */

const MARCA = "SONDA|";
const ORG = "a1326000-0000-4000-8000-0000000000a1";
const ORG2 = "a1326000-0000-4000-8000-0000000000a2";
const DONA = "a1326000-0000-4000-8000-000000000001"; // dona da carteira do cliente
const PLANTAO = "a1326000-0000-4000-8000-000000000002"; // quem está no plantão
const CONTATO = "a1326000-0000-4000-8000-0000000000c1";
const FUNIL = "a1326000-0000-4000-8000-0000000000f1";
const FUNIL_COMUM = "a1326000-0000-4000-8000-0000000000f2";
const FUNIL_ORG2 = "a1326000-0000-4000-8000-0000000000f3";
const ETAPA = "a1326000-0000-4000-8000-0000000000e1";
const ETAPA_COMUM = "a1326000-0000-4000-8000-0000000000e2";
const ETAPA_ORG2 = "a1326000-0000-4000-8000-0000000000e3";
const LEAD = "a1326000-0000-4000-8000-0000000000b1";
const LEAD2 = "a1326000-0000-4000-8000-0000000000b2";

const MIGRATION = readFileSync("supabase/migrations/20261222145300_1326_funil_nasce_sem_responsavel.sql", "utf8");
const DESFAZER = readFileSync("hiperbold/desfazer/desfazer-1326.sql", "utf8")
  .replace(/^\\set.*$/m, "")
  .replace(/^begin;$/m, "")
  .replace(/^commit;$/m, "");

const SEMENTE = `
  begin;
  insert into auth.users(id,email) values ('${DONA}','dona-1326@invariant.test'),('${PLANTAO}','plantao-1326@invariant.test');
  insert into public.organizations(id,slug,legal_name,display_name) values
    ('${ORG}','org-1326','Org','Org'),('${ORG2}','org2-1326','Org2','Org2');
  insert into public.user_organizations(user_id,organization_id,role,accepted_at) values
    ('${DONA}','${ORG}','agent',now()),('${PLANTAO}','${ORG}','agent',now());
  insert into public.contacts(id,organization_id,name,phone_number,carteira_user_id,carteira_origem,carteira_definida_em) values
    ('${CONTATO}','${ORG}','Cliente','+5511913260001','${DONA}','manual',now());
  insert into public.crm_pipelines(id,organization_id,name,slug) values
    ('${FUNIL}','${ORG}','Plantão','plantao-1326'),('${FUNIL_COMUM}','${ORG}','Comum','comum-1326'),
    ('${FUNIL_ORG2}','${ORG2}','Outra','outra-1326');
  insert into public.crm_stages(id,organization_id,pipeline_id,name,slug,position) values
    ('${ETAPA}','${ORG}','${FUNIL}','Entrada','entrada-1326',1000),
    ('${ETAPA_COMUM}','${ORG}','${FUNIL_COMUM}','Entrada','entrada-1326',1000),
    ('${ETAPA_ORG2}','${ORG2}','${FUNIL_ORG2}','Entrada','entrada-1326',1000);
`;
const chave = (valor: string, funil = FUNIL) =>
  `update public.crm_pipelines set settings = coalesce(settings,'{}'::jsonb) || jsonb_build_object('nasce_sem_responsavel', '${valor}'::jsonb) where id='${funil}';`;
const negocio = (id: string, funil = FUNIL, etapa = ETAPA, dono: string | null = null) => `
  insert into public.crm_leads(id,organization_id,pipeline_id,stage_id,contact_id,title,status,owner_user_id,owner_kind,position_in_stage)
  values ('${id}','${ORG}','${funil}','${etapa}','${CONTATO}','Negócio','open',${dono ? `'${dono}','user'` : "null,null"},1000);`;
const dono = (id: string, rotulo: string) =>
  `select 'SONDA|${rotulo}|' || coalesce(owner_user_id::text,'ninguem') || '|' || coalesce(owner_kind,'-') || '|' || (assigned_at is not null)::text from public.crm_leads where id='${id}';`;
const CARTEIRA = `select 'SONDA|carteira|' || coalesce(carteira_user_id::text,'ninguem') || '|' || coalesce(carteira_origem,'-') from public.contacts where id='${CONTATO}';`;

function prova(corpo: string): string[] {
  return sql(`${SEMENTE}\n${corpo}\nreset role;\nrollback;`)
    .split("\n")
    .filter((l) => l.startsWith(MARCA))
    .map((l) => l.slice(MARCA.length));
}

const DELA = `${DONA}|user|true`;
const NINGUEM = "ninguem|-|false";
const INTACTA = `carteira|${DONA}|manual`;

describe("funil: negócio novo entra sem responsável (1326)", () => {
  it("desligada (o padrão), o negócio herda a carteira como sempre", () => {
    expect(prova(`${negocio(LEAD)} ${dono(LEAD, "a")} ${CARTEIRA}`)).toEqual([`a|${DELA}`, INTACTA]);
  });

  it("ligada, nasce sem dono, e a carteira do cliente fica intacta", () => {
    expect(prova(`${chave("true")} ${negocio(LEAD)} ${dono(LEAD, "a")} ${CARTEIRA}`)).toEqual([
      `a|${NINGUEM}`,
      INTACTA,
    ]);
  });

  it("vale só para o funil dela: o outro funil da empresa continua herdando", () => {
    expect(
      prova(`${chave("true")} ${negocio(LEAD, FUNIL_COMUM, ETAPA_COMUM)} ${dono(LEAD, "a")}`),
    ).toEqual([`a|${DELA}`]);
  });

  it.each(["false", '"true"', "1", "null", "{}", "[true]"])("valor %s conta como desligada", (valor) => {
    expect(prova(`${chave(valor)} ${negocio(LEAD)} ${dono(LEAD, "a")}`)).toEqual([`a|${DELA}`]);
  });

  it("a chave ligada no funil de OUTRA empresa não vale, nem com o negócio apontando para ele", () => {
    // O gatilho da etapa recusaria este negócio antes; desligá-lo aqui é o que põe à prova o
    // `organization_id` da leitura do funil, e não a trava vizinha.
    const l = prova(`
      ${chave("true", FUNIL_ORG2)}
      ${negocio(LEAD)} ${dono(LEAD, "a")}
      set local session_replication_role = replica;
      alter table public.crm_leads enable always trigger trg_crm_lead_nasce_na_carteira;
      ${negocio(LEAD2, FUNIL_ORG2, ETAPA_ORG2)} ${dono(LEAD2, "b")}`);
    expect(l).toEqual([`a|${DELA}`, `b|${DELA}`]);
  });

  it("carteira de quem não recebe atendimento: sem dono com a opção ligada ou desligada", () => {
    const l = prova(`
      update public.user_organizations set recebe_atendimento=false where user_id='${DONA}' and organization_id='${ORG}';
      ${negocio(LEAD)} ${dono(LEAD, "desligada")}
      ${chave("true")} ${negocio(LEAD2)} ${dono(LEAD2, "ligada")} ${CARTEIRA}`);
    expect(l).toEqual([`desligada|${NINGUEM}`, `ligada|${NINGUEM}`, INTACTA]);
  });

  it("negócio criado já com dono escolhido mantém o dono", () => {
    const l = prova(`${chave("true")} ${negocio(LEAD, FUNIL, ETAPA, PLANTAO)}
      select 'SONDA|a|' || owner_user_id from public.crm_leads where id='${LEAD}';`);
    expect(l).toEqual([`a|${PLANTAO}`]);
  });

  it("o negócio que nasce da conversa (fn_nascer_lead_da_conversa) respeita a chave", () => {
    const nasce = `select public.fn_nascer_lead_da_conversa('${ORG}','${CONTATO}','${FUNIL}','${ETAPA}','Da conversa','whatsapp');`;
    const ver = `select 'SONDA|' || coalesce(owner_user_id::text,'ninguem') from public.crm_leads where contact_id='${CONTATO}';`;
    expect(prova(`${chave("true")} ${nasce} ${ver}`)).toEqual(["ninguem"]);
    expect(prova(`${nasce} ${ver}`)).toEqual([DONA]);
  });

  it("quem move assume o negócio que nasceu sem dono, e a carteira segue com a dona", () => {
    // O mesmo UPDATE condicional de `assumirAoMover` (só pega negócio sem dono nenhum).
    const assume = (id: string) => `
      update public.crm_leads set owner_user_id='${PLANTAO}', owner_agent_id=null, owner_kind='user', assigned_at=now()
       where id='${id}' and organization_id='${ORG}' and owner_user_id is null and owner_agent_id is null;`;
    const l = prova(`
      ${chave("true")} ${negocio(LEAD)} ${assume(LEAD)} ${dono(LEAD, "plantao")}
      ${negocio(LEAD2, FUNIL_COMUM, ETAPA_COMUM)} ${assume(LEAD2)} ${dono(LEAD2, "comum")} ${CARTEIRA}`);
    expect(l).toEqual([`plantao|${PLANTAO}|user|true`, `comum|${DELA}`, INTACTA]);
  });

  it("definir a carteira à mão continua adotando o negócio aberto sem dono", () => {
    const l = prova(`
      update public.user_organizations set role='manager' where user_id='${DONA}' and organization_id='${ORG}';
      ${chave("true")} ${negocio(LEAD)} ${dono(LEAD, "antes")}
      select public.fn_definir_carteira_do_cliente('${ORG}','${DONA}','${CONTATO}','${PLANTAO}','manual');
      ${dono(LEAD, "depois")}`);
    expect(l).toEqual([`antes|${NINGUEM}`, `depois|${PLANTAO}|user|true`]);
  });

  it("a função segue fora do alcance da REST", () => {
    const l = prova(`select 'SONDA|' || r || '|' || has_function_privilege(r,'public.fn_crm_lead_nasce_na_carteira()','execute')::text
      from unnest(array['anon','authenticated']) r order by r;`);
    expect(l).toEqual(["anon|false", "authenticated|false"]);
  });

  it("desfazer volta à herança de sempre, e reaplicar devolve a mesma função", () => {
    const foto = (r: string) =>
      `select 'SONDA|${r}|' || md5(pg_get_functiondef(p.oid)) || '|' || coalesce(p.proacl::text,'') from pg_proc p where p.oid='public.fn_crm_lead_nasce_na_carteira()'::regprocedure;`;
    const l = prova(`
      ${chave("true")} ${foto("f")}
      ${DESFAZER} ${foto("d")} ${negocio(LEAD)} ${dono(LEAD, "desfeita")}
      ${MIGRATION} ${foto("f")} ${negocio(LEAD2)} ${dono(LEAD2, "reaplicada")}
      ${MIGRATION} ${foto("f")}`);
    const fotos = l.filter((x) => x.startsWith("f|"));
    expect(fotos).toHaveLength(3);
    expect(new Set(fotos).size).toBe(1);
    expect(l.find((x) => x.startsWith("d|"))?.slice(2)).not.toBe(fotos[0]?.slice(2));
    expect(l).toContain(`desfeita|${DELA}`);
    expect(l).toContain(`reaplicada|${NINGUEM}`);
  });

  it("sem a 1322, a migration recusa em vez de criar uma função que quebraria", () => {
    expect(() =>
      sql(`${SEMENTE}\nalter function public.fn_pode_receber_atendimento(uuid,uuid) rename to fn_1322_ausente;\n${MIGRATION}\nrollback;`),
    ).toThrow(/depende da 1322/);
  });

  // O update.sh aplica o baseline sem ON_ERROR_STOP e sem transação: a recusa não pode deixar a troca passar depois.
  it.each([
    ["a migration", DESFAZER, MIGRATION],
    ["o desfazer", MIGRATION, DESFAZER],
  ])("sem a 1322, %s não troca a função mesmo com o psql seguindo depois do erro", (_nome, partida, arquivo) => {
    const foto = `select 'SONDA|' || md5(pg_get_functiondef('public.fn_crm_lead_nasce_na_carteira()'::regprocedure));`;
    const [antes, recusada, aplicada] = sql(`
      ${partida}
      ${foto}
      alter function public.fn_pode_receber_atendimento(uuid,uuid) rename to fn_1322_ausente;
      \\set ON_ERROR_STOP off
      ${arquivo}
      \\set ON_ERROR_STOP on
      ${foto}
      alter function public.fn_1322_ausente(uuid,uuid) rename to fn_pode_receber_atendimento;
      ${arquivo}
      ${foto}
      ${MIGRATION}`)
      .split("\n")
      .filter((l) => l.startsWith(MARCA));
    expect(recusada).toBe(antes);
    expect(aplicada).not.toBe(antes);
  });
});
