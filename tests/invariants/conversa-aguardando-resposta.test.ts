import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { aguardaResposta } from "@/lib/inbox/aguardando-resposta";

import { GOV_ORG, GOV_SESSION, seedGov } from "./gov-helpers";

/**
 * `conversations.awaiting_reply` (migration 1027) provada no Postgres do
 * baseline: a coluna gerada que o filtro "Aguardando resposta" do Chat lê.
 *
 * Régua: a última mensagem é do cliente — `last_inbound_at` existe e é
 * ESTRITAMENTE posterior a `last_outbound_at` (ou não há mensagem nossa). Cada
 * caso usa uma conversa própria (e um contato próprio, por causa de
 * `uniq_conversations_1to1_per_contact_session`), para um vermelho não arrastar
 * os seguintes. Cada caso também confere que a régua do cliente
 * (`lib/inbox/aguardando-resposta.ts`, usada no evento em tempo real) diz o
 * mesmo que o banco.
 */

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 3,
});

let base: Date;
const t = (minutos: number) => new Date(base.getTime() + minutos * 60_000).toISOString();

async function novaConversa(): Promise<string> {
  const id = randomUUID();
  const contato = randomUUID();
  await pool.query("insert into contacts(id,organization_id,display_name) values($1,$2,$3)", [
    contato,
    GOV_ORG,
    "Cliente aguardando",
  ]);
  await pool.query(
    `insert into conversations(id,organization_id,contact_id,channel_session_id,status) values($1,$2,$3,$4,'open')`,
    [id, GOV_ORG, contato, GOV_SESSION],
  );
  return id;
}

/** O caminho do webhook: `fn_mark_conversation_message` move os carimbos. */
async function marcar(conv: string, direction: "inbound" | "outbound", at: string) {
  await pool.query("select fn_mark_conversation_message($1,$2,'Mensagem de teste',$3::timestamptz)", [
    conv,
    direction,
    at,
  ]);
}

async function linha(conv: string) {
  const r = await pool.query(
    "select awaiting_reply,last_inbound_at,last_outbound_at,is_group from conversations where id=$1",
    [conv],
  );
  return r.rows[0] as {
    awaiting_reply: boolean;
    last_inbound_at: Date | null;
    last_outbound_at: Date | null;
    is_group: boolean;
  };
}

/** O banco e a régua do cliente respondem o mesmo; devolve a resposta do banco. */
async function aguardando(conv: string): Promise<boolean> {
  const l = await linha(conv);
  expect(aguardaResposta(l), "régua do cliente diverge da coluna gerada").toBe(l.awaiting_reply);
  return l.awaiting_reply;
}

beforeAll(async () => {
  seedGov();
  const r = await pool.query("select date_trunc('minute', now() - interval '6 hours') as base");
  base = r.rows[0].base;
});

afterAll(async () => {
  await pool.end();
});

describe("conversations.awaiting_reply — a última mensagem é do cliente (1027)", () => {
  it("a coluna existe, é gerada e não aceita escrita", async () => {
    const r = await pool.query(
      `select is_generated, data_type from information_schema.columns
        where table_schema='public' and table_name='conversations' and column_name='awaiting_reply'`,
    );
    expect(r.rows[0]).toEqual({ is_generated: "ALWAYS", data_type: "boolean" });
    const conv = await novaConversa();
    await expect(
      pool.query("update conversations set awaiting_reply = true where id=$1", [conv]),
    ).rejects.toThrow(/can only be updated to DEFAULT/i);
  });

  it("sem mensagens ⇒ false", async () => {
    const conv = await novaConversa();
    expect(await aguardando(conv)).toBe(false);
  });

  it("só inbound ⇒ true", async () => {
    const conv = await novaConversa();
    await marcar(conv, "inbound", t(0));
    expect(await aguardando(conv)).toBe(true);
  });

  it("inbound depois de outbound ⇒ true", async () => {
    const conv = await novaConversa();
    await marcar(conv, "outbound", t(0));
    expect(await aguardando(conv)).toBe(false);
    await marcar(conv, "inbound", t(5));
    expect(await aguardando(conv)).toBe(true);
  });

  it("outbound depois do inbound ⇒ false", async () => {
    const conv = await novaConversa();
    await marcar(conv, "inbound", t(0));
    await marcar(conv, "outbound", t(5));
    expect(await aguardando(conv)).toBe(false);
  });

  it("empate (inbound = outbound) ⇒ false — o `>` é estrito", async () => {
    const conv = await novaConversa();
    await marcar(conv, "inbound", t(10));
    await marcar(conv, "outbound", t(10));
    expect(await aguardando(conv)).toBe(false);
  });

  it("envio pelo CRM (update direto de last_outbound_at, sem a função) ⇒ false", async () => {
    // `app/api/v1/messages/_handler.ts` grava `last_outbound_at` direto na
    // conversa, sem `fn_mark_conversation_message`; a coluna gerada acompanha.
    const conv = await novaConversa();
    await marcar(conv, "inbound", t(0));
    expect(await aguardando(conv)).toBe(true);
    await pool.query(
      "update conversations set last_outbound_at=$2::timestamptz, last_message_at=$2::timestamptz, unread_count_for_assignee=0 where id=$1",
      [conv, t(3)],
    );
    expect(await aguardando(conv)).toBe(false);
  });

  it("zerar não lidas (abrir a conversa) NÃO tira do filtro", async () => {
    const conv = await novaConversa();
    await marcar(conv, "inbound", t(0));
    await pool.query("update conversations set unread_count_for_assignee=0 where id=$1", [conv]);
    expect(await aguardando(conv)).toBe(true);
  });

  it("o índice parcial existe na ordem da lista", async () => {
    const r = await pool.query(
      "select indexdef from pg_indexes where schemaname='public' and indexname='idx_conversations_awaiting_reply'",
    );
    expect(r.rows[0]?.indexdef).toMatch(/organization_id, last_message_at DESC NULLS LAST\) WHERE awaiting_reply/);
  });
});
