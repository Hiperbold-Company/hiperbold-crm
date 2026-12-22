/**
 * O NÚMERO REFEITO CONTINUA A CONVERSA (migration 1275, oficial #4062).
 *
 * O controle que mais importa é o das conexões VIVAS: há empresa com vários números e uma conversa
 * por conexão, e nada disso pode se misturar.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const ORG = randomUUID();
const OUTRA_ORG = randomUUID();

function conexao(fone: string | null, arquivada: boolean, org = ORG): string {
  const id = randomUUID();
  sql(`insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, status, phone_number, archived_at)
       values ('${id}', '${org}', 'inv-1275-${id}', '\\x00'::bytea, 'WORKING', ${fone ? `'${fone}'` : "null"}, ${arquivada ? "now()" : "null"});`);
  return id;
}
function contato(org = ORG): string {
  const id = randomUUID();
  sql(`insert into public.contacts (id, organization_id, source, display_name) values ('${id}', '${org}', 'whatsapp', 'Cliente 1275');`);
  return id;
}
const upsert = (c: string, s: string, org = ORG) =>
  lastLine(sql(`select public.fn_upsert_wa_conversation('${org}', '${c}', '${s}');`));
const sessaoDa = (conversa: string) =>
  lastLine(sql(`select channel_session_id from public.conversations where id = '${conversa}';`));

beforeAll(() => {
  for (const id of [ORG, OUTRA_ORG]) {
    sql(`insert into public.organizations (id, slug, legal_name, display_name) values ('${id}', 'inv-1275-${id}', 'Invariante 1275', 'Invariante 1275');`);
  }
});

describe("o número refeito", () => {
  it("leva a conversa para a conexão nova com o estado dela, com ou sem o nono dígito", () => {
    const antiga = conexao("+553171110001", true);
    const c = contato();
    const conversa = upsert(c, antiga);
    sql(`update public.conversations set status = 'pending', bot_silenced_until = '2030-01-01', provider_conversation_id = 'th-1' where id = '${conversa}';`);
    const nova = conexao("+5531971110001", false);
    expect(upsert(c, nova)).toBe(conversa);
    expect(sessaoDa(conversa)).toBe(nova);
    expect(
      lastLine(sql(`select status || '|' || (bot_silenced_until = '2030-01-01') || '|' || (provider_conversation_id is null) from public.conversations where id = '${conversa}';`)),
    ).toBe("pending|true|true");
    // A mensagem seguinte cai na mesma conversa.
    expect(upsert(c, nova)).toBe(conversa);
  });

  it("nunca mistura duas conexões VIVAS", () => {
    const a = conexao("+5531971110002", false);
    const b = conexao("+5531971110003", false);
    const c = contato();
    const daA = upsert(c, a);
    expect(upsert(c, b)).not.toBe(daA);
    expect(sessaoDa(daA)).toBe(a);
  });

  it.each([
    ["outro telefone", "+5531971110004", "+5531971110005"],
    ["telefone antigo desconhecido", null, "+5531971110006"],
  ])("conexão arquivada de %s: conversa nova, a antiga fica", (_n, fone, novo) => {
    const antiga = conexao(fone, true);
    const c = contato();
    const velha = upsert(c, antiga);
    expect(upsert(c, conexao(novo, false))).not.toBe(velha);
    expect(sessaoDa(velha)).toBe(antiga);
  });

  it("quem já tem conversa na conexão nova continua com ela", () => {
    const c = contato();
    const nova = conexao("+5531971110007", false);
    const atual = upsert(c, nova);
    const velha = upsert(c, conexao("+5531971110007", true));
    expect(upsert(c, nova)).toBe(atual);
    expect(velha).not.toBe(atual);
  });

  it("conexão arquivada de outra empresa com o mesmo número não é fonte", () => {
    const deFora = conexao("+5531971110008", true, OUTRA_ORG);
    const cDeFora = contato(OUTRA_ORG);
    const conversaDeFora = upsert(cDeFora, deFora, OUTRA_ORG);
    upsert(contato(), conexao("+5531971110008", false));
    expect(sessaoDa(conversaDeFora)).toBe(deFora);
  });
});
