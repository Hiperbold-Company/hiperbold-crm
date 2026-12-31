/**
 * Migration 1324 — definir a carteira do contato não tira a conversa do colega que a
 * assumiu ENQUANTO a função rodava.
 *
 * A corrida é de verdade: duas conexões. A primeira assume a conversa e segura a
 * transação aberta; a segunda define a carteira, lista a conversa ainda com o dono
 * velho e fica esperando a trava da linha; a primeira confirma. O mesmo roteiro roda
 * com a definição anterior (tirada do `desfazer-1324.sql`) e perde a conversa: é a
 * contraprova de que o caso mede a corrida.
 *
 * O último bloco cobre a outra metade da entrega: a integração entrega a conversa e o
 * cliente sem carteira passa a ser do destinatário (`fn_carteira_vazia_ao_destinatario`),
 * só enquanto a conversa da chamada ainda é dele.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const ORG = "a1324000-0000-4000-8000-000000000001";
const OUTRA_ORG = "a1324000-0000-4000-8000-000000000002";
const GESTOR = "a1324000-1111-4000-8000-000000000001";
const VENDEDOR = "a1324000-1111-4000-8000-000000000002";
const COLEGA = "a1324000-1111-4000-8000-000000000003";
const ANTERIOR = "a1324000-1111-4000-8000-000000000004";
const CONTATO = "a1324000-2222-4000-8000-000000000001";
const CANAIS = [1, 2, 3].map((n) => `a1324000-3333-4000-8000-00000000000${n}`) as [string, string, string];
// A função percorre as conversas por id: a disputada vem primeiro, e a outra prova que o laço seguiu.
const DISPUTADA = "a1324000-4444-4000-8000-000000000001";
const SEM_DISPUTA = "a1324000-4444-4000-8000-000000000002";
const FUNIL = "a1324000-5555-4000-8000-000000000001";
const ETAPA = "a1324000-5555-4000-8000-000000000002";
const NEGOCIO = "a1324000-6666-4000-8000-000000000001";

const MIGRATION = readFileSync(
  "supabase/migrations/20261222145100_1324_carteira_respeita_quem_assumiu.sql",
  "utf8",
);
// `gov-helpers` já manda ON_ERROR_STOP; o `\set` do arquivo é para quem o roda à mão.
const DESFAZER = readFileSync("hiperbold/desfazer/desfazer-1324.sql", "utf8");

const BASELINE = readFileSync("supabase/baseline.sql", "utf8");
const BLOCO_DO_BASELINE = BASELINE.slice(
  BASELINE.indexOf("-- ---- a carteira respeita quem assumiu a conversa no meio (migration 1324"),
  BASELINE.indexOf("-- ---- VARREDURA anon: função nova nasce exposta"),
);

const um = (consulta: string) => lastLine(sql(consulta));
const donoDaConversa = (id: string) =>
  um(`select coalesce(assigned_to_user_id::text, 'NULL') from public.conversations where id = '${id}';`);
const carteira = (id: string) =>
  um(`select coalesce(carteira_user_id::text, 'NULL') from public.contacts where id = '${id}';`);
const digital = () =>
  um(`select string_agg(md5(pg_get_functiondef(p.oid)) || ' ' || p.proacl::text, ' ; ' order by p.proname) from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname in ('fn_definir_carteira_do_cliente', 'fn_carteira_vazia_ao_destinatario');`);

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${GESTOR}', 'g-1324@invariant.test'), ('${VENDEDOR}', 'v-1324@invariant.test'),
      ('${COLEGA}', 'c-1324@invariant.test'), ('${ANTERIOR}', 'a-1324@invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'org-1324', 'Org', 'Org'), ('${OUTRA_ORG}', 'outra-1324', 'Outra', 'Outra');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${GESTOR}', '${ORG}', 'manager', now()), ('${VENDEDOR}', '${ORG}', 'agent', now()),
      ('${COLEGA}', '${ORG}', 'agent', now()), ('${ANTERIOR}', '${ORG}', 'agent', now());
    insert into public.contacts (id, organization_id, display_name) values ('${CONTATO}', '${ORG}', 'Cliente');
    insert into public.channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted) values
      ('${CANAIS[0]}', '${ORG}', 'inv-1324-1', 'WORKING', 'x'::bytea),
      ('${CANAIS[1]}', '${ORG}', 'inv-1324-2', 'WORKING', 'x'::bytea),
      ('${CANAIS[2]}', '${ORG}', 'inv-1324-3', 'WORKING', 'x'::bytea);
    insert into public.crm_pipelines (id, organization_id, name, slug) values ('${FUNIL}', '${ORG}', 'Funil', 'funil-1324');
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${ETAPA}', '${ORG}', '${FUNIL}', 'Entrada', 'entrada-1324', 1000);
  `);
});

/** Volta ao começo: as duas conversas com `dono` (null = sem dono) e a carteira igual a ele. */
function prepara(dono: string | null) {
  const valor = dono ? `'${dono}'` : "null";
  sql(`
    delete from public.crm_leads where organization_id = '${ORG}';
    delete from public.conversations where organization_id = '${ORG}';
    update public.contacts
       set carteira_user_id = ${valor},
           carteira_origem = ${dono ? "'manual'" : "null"},
           carteira_definida_em = ${dono ? "now()" : "null"}
     where id = '${CONTATO}';
    insert into public.conversations
      (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, bot_silenced_until) values
      ('${DISPUTADA}', '${ORG}', '${CONTATO}', '${CANAIS[0]}', 'claimed', ${valor}, 'infinity'),
      ('${SEM_DISPUTA}', '${ORG}', '${CONTATO}', '${CANAIS[1]}', 'claimed', ${valor}, 'infinity');
  `);
  // Sem isto a carteira nem olharia para a conversa, e o caso passaria sem medir nada.
  expect(
    um(`select count(*) from public.conversations c
         where c.organization_id = '${ORG}' and public.comando_da_conversa(c) <> 'automatico';`),
  ).toBe("2");
}

const abrir = () => {
  const container = process.env.TEST_DB_CONTAINER;
  if (!container) throw new Error("rode via pnpm test:db");
  const p = spawn("docker", [
    "exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-qAt", "-v", "ON_ERROR_STOP=1", "-f", "-",
  ]);
  let saida = "";
  let erro = "";
  p.stdout.on("data", (s) => { saida += String(s); });
  p.stderr.on("data", (s) => { erro += String(s); });
  const fim = new Promise<void>((resolve, reject) => {
    p.once("error", reject);
    p.once("close", (c) => (c === 0 ? resolve() : reject(new Error(`psql ${c}: ${erro}`))));
  });
  void fim.catch(() => undefined);
  return { stdin: p.stdin, fim, saida: () => saida };
};

/**
 * Duas conexões: a primeira roda `primeiro` e segura a transação; a segunda roda `segundo` e
 * tem de PARAR numa trava; a primeira roda `antesDoCommit` e confirma. Erro de qualquer uma
 * (deadlock inclusive) reprova.
 */
async function cruzar(primeiro: string, segundo: string, antesDoCommit = "") {
  const um = abrir();
  const dois = abrir();
  try {
    um.stdin.write(`begin; ${primeiro}\n\\echo SEGURANDO\n`);
    await expect.poll(um.saida, { timeout: 10_000, interval: 50 }).toContain("SEGURANDO");
    dois.stdin.end(`set application_name = 'inv-1324-segunda'; ${segundo}\n`);
    await expect
      .poll(
        () => sql("select count(*) from pg_stat_activity where application_name = 'inv-1324-segunda' and wait_event_type = 'Lock';"),
        { timeout: 10_000, interval: 50 },
      )
      .toBe("1");
    um.stdin.end(`${antesDoCommit}\ncommit;\n`);
    await Promise.all([um.fim, dois.fim]);
  } finally {
    if (!um.stdin.writableEnded) um.stdin.end("rollback;\n");
    if (!dois.stdin.writableEnded) dois.stdin.end();
    await Promise.allSettled([um.fim, dois.fim]);
  }
}

const colegaAssume = (conversa: string) =>
  `select count(*) from public.fn_conversation_assign('${ORG}', '${conversa}', '${COLEGA}', 'transfer');`;

/** O colega assume a disputada enquanto o gestor passa a carteira para o vendedor. */
const corrida = () =>
  cruzar(
    colegaAssume(DISPUTADA),
    `set role service_role;
     select public.fn_definir_carteira_do_cliente('${ORG}', '${GESTOR}', '${CONTATO}', '${VENDEDOR}', 'manual');`,
  );

describe("1324 — desfazer e reaplicar", () => {
  it("desfazer volta à definição anterior e tira a função nova; a migration devolve as do baseline", () => {
    const doBaseline = digital();
    expect(doBaseline.split(" ; ")).toHaveLength(2);
    sql(DESFAZER);
    expect(digital().split(" ; ")).toHaveLength(1);
    expect(doBaseline).not.toContain(digital());
    sql(MIGRATION);
    expect(digital()).toBe(doBaseline);
  });

  it("sem a 1322, a migration não troca nada mesmo com o psql seguindo depois do erro", () => {
    sql(DESFAZER);
    const antes = digital();
    sql(`alter function public.fn_pode_receber_atendimento(uuid, uuid) rename to fn_1322_ausente;
         \\set ON_ERROR_STOP off
         ${MIGRATION}
         \\set ON_ERROR_STOP on
         alter function public.fn_1322_ausente(uuid, uuid) rename to fn_pode_receber_atendimento;`);
    expect(digital()).toBe(antes);
    sql(MIGRATION);
    expect(digital()).not.toBe(antes);
  });

  // O papel é opcional na instalação; onde existe, ganha execute em toda função nova.
  it.each([
    ["a migration", MIGRATION],
    ["o bloco do baseline", BLOCO_DO_BASELINE],
  ])("%s tira a execução de agent_worker, quando o papel existe", (_nome, arquivo) => {
    const pode = `select has_function_privilege('agent_worker', 'public.fn_carteira_vazia_ao_destinatario(uuid,uuid,uuid)', 'execute')`;
    const saida = sql(`begin;
      create role agent_worker;
      ${DESFAZER.replace(/^\\set.*$/m, "").replace(/^begin;$/m, "").replace(/^commit;$/m, "")}
      alter default privileges in schema public grant execute on functions to agent_worker;
      create function public.fn_controle_1324() returns int language sql as 'select 1';
      select 'controle=' || has_function_privilege('agent_worker', 'public.fn_controle_1324()', 'execute');
      ${arquivo}
      select 'nova=' || (${pode});
      rollback;`);
    expect(saida).toContain("controle=true");
    expect(saida).toContain("nova=false");
  });
});

describe("1324 — o colega assume enquanto a carteira é definida", () => {
  beforeEach(() => {
    sql(MIGRATION);
  });

  it.each([
    ["conversa sem dono", null],
    ["conversa do dono anterior da carteira", ANTERIOR],
  ])("%s: fica com o colega, sem erro, e a outra conversa vai para o dono novo", async (_nome, dono) => {
    prepara(dono);
    await corrida();
    expect(donoDaConversa(DISPUTADA)).toBe(COLEGA);
    expect(donoDaConversa(SEM_DISPUTA)).toBe(VENDEDOR);
    expect(carteira(CONTATO)).toBe(VENDEDOR);
  });

  it.each([
    ["conversa sem dono", null],
    ["conversa do dono anterior da carteira", ANTERIOR],
  ])("contraprova (%s): com a definição anterior o colega perdia a conversa", async (_nome, dono) => {
    prepara(dono);
    sql(DESFAZER);
    await corrida();
    expect(donoDaConversa(DISPUTADA)).toBe(VENDEDOR);
  });

  it("sem disputa, a carteira leva as duas conversas, como antes", () => {
    prepara(ANTERIOR);
    sql(`set role service_role;
         select public.fn_definir_carteira_do_cliente('${ORG}', '${GESTOR}', '${CONTATO}', '${VENDEDOR}', 'manual');`);
    expect([DISPUTADA, SEM_DISPUTA].map(donoDaConversa)).toEqual([VENDEDOR, VENDEDOR]);
  });
});

describe("a integração entrega a conversa: a carteira vazia vai para o destinatário", () => {
  const PREENCHER = (org: string, conversa: string, pessoa: string) =>
    `set role service_role;
     select coalesce(public.fn_carteira_vazia_ao_destinatario('${org}', '${conversa}', '${pessoa}')::text, 'NULL');`;
  const preencher = (org = ORG, conversa = DISPUTADA, pessoa = VENDEDOR) => um(PREENCHER(org, conversa, pessoa));
  const atribuir = (pessoa = VENDEDOR, conversa = DISPUTADA) =>
    sql(`set role service_role;
         select count(*) from public.fn_conversation_assign('${ORG}', '${conversa}', '${pessoa}', 'transfer', null, true);`);

  beforeEach(() => {
    sql(MIGRATION);
    prepara(null);
    sql(`update public.contacts set kind = 'person' where id = '${CONTATO}';
         insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id)
         values ('${NEGOCIO}', '${ORG}', '${FUNIL}', '${ETAPA}', 'Negócio', '${CONTATO}');`);
  });

  it("sem carteira: o atendente que recebeu vira o dono, com a outra conversa e o negócio sem dono", () => {
    atribuir();
    expect(preencher()).toBe(VENDEDOR);
    expect(carteira(CONTATO)).toBe(VENDEDOR);
    expect(donoDaConversa(SEM_DISPUTA)).toBe(VENDEDOR);
    expect(um(`select owner_user_id from public.crm_leads where id = '${NEGOCIO}';`)).toBe(VENDEDOR);
    // Repetir não muda nada.
    expect(preencher()).toBe("NULL");
  });

  it("carteira de outro: intacta, e a outra conversa não se move", () => {
    atribuir();
    sql(`update public.contacts set carteira_user_id = '${COLEGA}', carteira_origem = 'manual', carteira_definida_em = now()
          where id = '${CONTATO}';`);
    expect(preencher()).toBe("NULL");
    expect(carteira(CONTATO)).toBe(COLEGA);
    expect(donoDaConversa(SEM_DISPUTA)).toBe("NULL");
  });

  it("outra organização e contato de grupo: não grava", () => {
    atribuir();
    expect(preencher(OUTRA_ORG)).toBe("NULL");
    sql(`update public.contacts set kind = 'whatsapp_group' where id = '${CONTATO}';`);
    expect(preencher()).toBe("NULL");
    expect(carteira(CONTATO)).toBe("NULL");
  });

  it.each([
    ["atendente", VENDEDOR],
    ["gerente", GESTOR],
  ])("%s que não está com a conversa não leva a carteira", (_papel, pessoa) => {
    // Está com OUTRA conversa do mesmo contato: não basta, vale a da chamada.
    atribuir(pessoa, SEM_DISPUTA);
    atribuir(COLEGA);
    expect(preencher(ORG, DISPUTADA, pessoa)).toBe("NULL");
    expect(carteira(CONTATO)).toBe("NULL");
    // Contraprova: a função de "assumir" não olha a conversa e gravaria.
    expect(um(`set role service_role; select public.fn_assumir_carteira_vazia('${ORG}', '${pessoa}', '${CONTATO}');`)).toBe(pessoa);
  });

  it("corrida: o colega assume antes de a carteira ser gravada → fica vazia", async () => {
    atribuir(GESTOR);
    await cruzar(colegaAssume(DISPUTADA), PREENCHER(ORG, DISPUTADA, GESTOR));
    expect(donoDaConversa(DISPUTADA)).toBe(COLEGA);
    expect(carteira(CONTATO)).toBe("NULL");
  });

  it("corrida inversa: a carteira grava, o colega espera e depois assume a conversa", async () => {
    atribuir();
    await cruzar(PREENCHER(ORG, DISPUTADA, VENDEDOR), colegaAssume(DISPUTADA));
    expect(carteira(CONTATO)).toBe(VENDEDOR);
    expect(donoDaConversa(DISPUTADA)).toBe(COLEGA);
  });

  it("sem deadlock: o colega já tem a primeira conversa e pede a segunda, que é a da chamada", async () => {
    // Travar primeiro a conversa da chamada (id maior) cruzaria com quem trava em ordem de id.
    atribuir(VENDEDOR, SEM_DISPUTA);
    await cruzar(colegaAssume(DISPUTADA), PREENCHER(ORG, SEM_DISPUTA, VENDEDOR), colegaAssume(SEM_DISPUTA));
    expect([DISPUTADA, SEM_DISPUTA].map(donoDaConversa)).toEqual([COLEGA, COLEGA]);
    expect(carteira(CONTATO)).toBe("NULL");
  });

  it("só service_role executa", () => {
    expect(
      um(`select string_agg(grantee, ',' order by grantee) from information_schema.routine_privileges
           where routine_schema = 'public' and routine_name = 'fn_carteira_vazia_ao_destinatario'
             and grantee in ('PUBLIC', 'anon', 'authenticated', 'service_role');`),
    ).toBe("service_role");
  });
});
