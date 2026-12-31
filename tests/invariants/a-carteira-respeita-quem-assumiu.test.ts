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
 * cliente sem carteira passa a ser do destinatário (`fn_assumir_carteira_vazia`).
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
const DE_FORA = "a1324000-2222-4000-8000-000000000002";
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

const um = (consulta: string) => lastLine(sql(consulta));
const donoDaConversa = (id: string) =>
  um(`select coalesce(assigned_to_user_id::text, 'NULL') from public.conversations where id = '${id}';`);
const carteira = (id: string) =>
  um(`select coalesce(carteira_user_id::text, 'NULL') from public.contacts where id = '${id}';`);
const digital = () =>
  um(`select md5(pg_get_functiondef(p.oid)) || ' ' || p.proacl::text from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.proname = 'fn_definir_carteira_do_cliente';`);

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
    insert into public.contacts (id, organization_id, display_name) values
      ('${CONTATO}', '${ORG}', 'Cliente'), ('${DE_FORA}', '${OUTRA_ORG}', 'De fora');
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

/** O colega assume a disputada enquanto o gestor passa a carteira para o vendedor. */
async function corrida() {
  const container = process.env.TEST_DB_CONTAINER;
  if (!container) throw new Error("rode via pnpm test:db");
  const abrir = () => {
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
  const colega = abrir();
  const gestor = abrir();
  try {
    colega.stdin.write(
      `begin; select count(*) from public.fn_conversation_assign('${ORG}', '${DISPUTADA}', '${COLEGA}', 'transfer');\n\\echo ASSUMIU\n`,
    );
    await expect.poll(colega.saida, { timeout: 10_000, interval: 50 }).toContain("ASSUMIU");
    gestor.stdin.end(
      `set application_name = 'inv-1324-carteira'; set role service_role;
       select public.fn_definir_carteira_do_cliente('${ORG}', '${GESTOR}', '${CONTATO}', '${VENDEDOR}', 'manual');`,
    );
    // A carteira já listou a conversa e parou na linha que o colega segura.
    await expect
      .poll(
        () => sql("select count(*) from pg_stat_activity where application_name = 'inv-1324-carteira' and wait_event_type = 'Lock';"),
        { timeout: 10_000, interval: 50 },
      )
      .toBe("1");
    colega.stdin.end("commit;\n");
    await Promise.all([colega.fim, gestor.fim]);
  } finally {
    if (!colega.stdin.writableEnded) colega.stdin.end("rollback;\n");
    if (!gestor.stdin.writableEnded) gestor.stdin.end();
    await Promise.allSettled([colega.fim, gestor.fim]);
  }
}

describe("1324 — desfazer e reaplicar", () => {
  it("desfazer volta à definição anterior, e a migration devolve a do baseline", () => {
    const doBaseline = digital();
    sql(DESFAZER);
    expect(digital()).not.toBe(doBaseline);
    sql(MIGRATION);
    expect(digital()).toBe(doBaseline);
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
  /** O que a chave de API faz, na ordem: atribui a conversa e preenche a carteira. */
  const entregar = (org: string, contato: string) =>
    um(`set role service_role;
        select coalesce(public.fn_assumir_carteira_vazia('${org}', '${VENDEDOR}', '${contato}')::text, 'NULL');`);
  const atribuir = () =>
    sql(`set role service_role;
         select count(*) from public.fn_conversation_assign('${ORG}', '${DISPUTADA}', '${VENDEDOR}', 'transfer', null, true);`);

  beforeEach(() => {
    sql(MIGRATION);
    prepara(null);
    sql(`insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id)
         values ('${NEGOCIO}', '${ORG}', '${FUNIL}', '${ETAPA}', 'Negócio', '${CONTATO}');`);
  });

  it("sem carteira: o atendente que recebeu vira o dono, com a outra conversa e o negócio sem dono", () => {
    atribuir();
    expect(entregar(ORG, CONTATO)).toBe(VENDEDOR);
    expect(carteira(CONTATO)).toBe(VENDEDOR);
    expect(donoDaConversa(SEM_DISPUTA)).toBe(VENDEDOR);
    expect(um(`select owner_user_id from public.crm_leads where id = '${NEGOCIO}';`)).toBe(VENDEDOR);
    // Repetir não muda nada.
    expect(entregar(ORG, CONTATO)).toBe("NULL");
  });

  it("carteira de outro: intacta, e a outra conversa não se move", () => {
    atribuir();
    sql(`update public.contacts set carteira_user_id = '${COLEGA}', carteira_origem = 'manual', carteira_definida_em = now()
          where id = '${CONTATO}';`);
    expect(entregar(ORG, CONTATO)).toBe("NULL");
    expect(carteira(CONTATO)).toBe(COLEGA);
    expect(donoDaConversa(SEM_DISPUTA)).toBe("NULL");
  });

  it("contato de outra organização: não grava", () => {
    try {
      expect(entregar(ORG, DE_FORA)).toBe("NULL");
    } catch (e) {
      expect(String((e as { stderr?: unknown }).stderr)).toContain("carteira_");
    }
    expect(carteira(DE_FORA)).toBe("NULL");
  });
});
