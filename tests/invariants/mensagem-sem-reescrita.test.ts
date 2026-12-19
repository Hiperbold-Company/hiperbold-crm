import { describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

/**
 * Migration 1269 (D-258): a sessão do PostgREST não escreve em `messages`.
 *
 * `messages` tinha GRANT ALL para `authenticated`, e as policies de escrita aceitam o `agent`: pela
 * REST, um atendente reescrevia texto, autor, direção e mídia de qualquer mensagem da empresa,
 * apagava uma e reinseria outra, ou forjava uma "recebida". A 1269 tira da sessão INSERT, UPDATE,
 * DELETE e TRUNCATE; quem escreve é o servidor, pelo client admin (`service_role`), depois de a rota
 * decidir a autorização com leituras da sessão sob RLS.
 *
 * A recusa é de PRIVILÉGIO, não de RLS: vale para qualquer papel da organização e para o platform
 * admin FULL, e o controle positivo é o `service_role` (e a conexão direta) gravando a mesma linha.
 *
 * Sabotagens que deixam este arquivo vermelho:
 *   - tirar o `revoke` do bloco da 1269 no baseline → todas as recusas e o catálogo;
 *   - revogar também de `service_role` → os controles positivos;
 *   - não derrubar as travas `support_write_*` → o caso das travas.
 *
 * Roda via `pnpm test:db tests/invariants/mensagem-sem-reescrita.test.ts`.
 */

const MARCA = "SONDA|";
const U = (n: number) => `1269a000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = U(1);
const AGENTE = U(2);
const GERENTE = U(3);
const ADMIN = U(4);
const FULL = U(5);
const SESSAO = U(10);
const CONTATO = U(11);
const CONVERSA = U(12);
const RECEBIDA = U(20);
const PROPRIA = U(21);
const NOVA = U(30);
const NEGADO = "permission denied for table messages";

const como = (quem: string) => `set local role authenticated;
  select set_config('request.jwt.claims', '{"sub":"${quem}","role":"authenticated","aal":"aal2"}', true);`;
const comoServico = `set local role service_role;
  select set_config('request.jwt.claims', '{"role":"service_role"}', true);`;

const fixture = `
  insert into auth.users (id, email) values
    ('${AGENTE}', 'agente-i1269@invariant.test'),
    ('${GERENTE}', 'gerente-i1269@invariant.test'),
    ('${ADMIN}', 'admin-i1269@invariant.test'),
    ('${FULL}', 'full-i1269@invariant.test')
    on conflict (id) do nothing;
  delete from public.platform_admins where user_id = '${FULL}';
  insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason)
    values ('${FULL}', '${FULL}', 'full', false, 'invariante 1269');
  insert into public.organizations (id, slug, legal_name, display_name)
    values ('${ORG}', 'i1269', 'i1269 LTDA', 'i1269') on conflict (id) do nothing;
  insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
    ('${AGENTE}', '${ORG}', 'agent', now()),
    ('${GERENTE}', '${ORG}', 'manager', now()),
    ('${ADMIN}', '${ORG}', 'admin', now())
    on conflict do nothing;
  insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
    values ('${SESSAO}', '${ORG}', 'i1269', '\\x00'::bytea) on conflict (id) do nothing;
  insert into public.contacts (id, organization_id, display_name)
    values ('${CONTATO}', '${ORG}', 'Contato 1269') on conflict (id) do nothing;
  insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assignee_kind)
    values ('${CONVERSA}', '${ORG}', '${CONTATO}', '${SESSAO}', 'open', '${AGENTE}', 'user') on conflict (id) do nothing;
  insert into public.messages
    (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via, sent_by_user_id, external_id) values
    ('${RECEBIDA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'inbound', 'received',
     'o que o cliente escreveu', 'external_device', null, 'ext-recebida'),
    ('${PROPRIA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'outbound', 'sent',
     'o que o agente escreveu', 'user', '${AGENTE}', 'ext-propria');
`;

const insertDe = (autor: string) => `insert into public.messages
  (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via, sent_by_user_id)
  values ('${NOVA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'outbound', 'queued', 'nova', 'user', '${autor}')`;

const ESCRITAS = (autor: string): ReadonlyArray<readonly [string, string]> => [
  ["INSERT da própria saída", insertDe(autor)],
  ["UPDATE do corpo da própria saída", `update public.messages set body = 'reescrito' where id = '${PROPRIA}'`],
  ["UPDATE regravando o mesmo valor", `update public.messages set body = body where id = '${RECEBIDA}'`],
  ["DELETE de uma recebida", `delete from public.messages where id = '${RECEBIDA}'`],
];

function erroDe(script: string): string | null {
  try {
    sql(script);
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

function contagem(prefixo: string, dml: string): string[] {
  return sql(`begin;
      ${fixture}
      ${prefixo}
      with w as (${dml} returning 1) select '${MARCA}' || count(*) from w;
      rollback;`)
    .split("\n")
    .filter((l) => l.startsWith(MARCA))
    .map((l) => l.slice(MARCA.length));
}

describe("1269 — a sessão não escreve em messages", () => {
  it("setup: a fixture e a leitura da sessão funcionam (a recusa abaixo não é fixture quebrada)", () => {
    const lidas = sql(`begin; ${fixture} ${como(AGENTE)}
      select '${MARCA}' || count(*) from public.messages where organization_id = '${ORG}'; rollback;`)
      .split("\n")
      .filter((l) => l.startsWith(MARCA));
    expect(lidas).toEqual([`${MARCA}2`]);
  });

  for (const [papel, quem] of [
    ["agent", AGENTE],
    ["manager", GERENTE],
    ["admin", ADMIN],
    ["platform admin FULL", FULL],
  ] as const) {
    for (const [nome, dml] of ESCRITAS(quem)) {
      it(`${papel}: ${nome} → permission denied`, () => {
        const erro = erroDe(`begin; ${fixture} ${como(quem)} ${dml}; rollback;`);
        expect(erro).not.toBeNull();
        expect(erro).toContain(NEGADO);
      });
    }
  }

  it("TRUNCATE pela sessão → permission denied", () => {
    expect(erroDe(`begin; ${fixture} ${como(ADMIN)} truncate public.messages; rollback;`)).toContain(NEGADO);
  });

  it("controle: service_role insere, altera e apaga", () => {
    expect(contagem(comoServico, insertDe(AGENTE))).toEqual(["1"]);
    expect(contagem(comoServico, `update public.messages set body = 'editada pelo servidor' where id = '${PROPRIA}'`)).toEqual(["1"]);
    expect(contagem(comoServico, `delete from public.messages where id = '${PROPRIA}'`)).toEqual(["1"]);
  });

  it("controle: a conexão direta (dono) segue gravando", () => {
    expect(contagem("", `update public.messages set body = body where id = '${RECEBIDA}'`)).toEqual(["1"]);
  });

  it("catálogo: authenticated e anon sem INSERT/UPDATE/DELETE/TRUNCATE; service_role com os quatro", () => {
    const out = sql(`select string_agg(r || ':' || p || '=' || has_table_privilege(r, 'public.messages', p)::text, ',' order by r, p)
      from unnest(array['anon','authenticated','service_role']) r, unnest(array['INSERT','UPDATE','DELETE','TRUNCATE']) p;`);
    for (const r of ["anon", "authenticated"]) {
      for (const p of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) expect(out).toContain(`${r}:${p}=false`);
    }
    for (const p of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) expect(out).toContain(`service_role:${p}=true`);
    expect(sql(`select has_table_privilege('authenticated', 'public.messages', 'SELECT');`)).toBe("t");
  });

  it("catálogo: a versão anterior da 1269 e as travas support_write_* saíram de messages", () => {
    expect(
      sql(`select count(*) from pg_trigger where tgrelid = 'public.messages'::regclass
            and tgname = 'trg_messages_sessao_nao_reescreve_historico';`),
    ).toBe("0");
    expect(
      sql(`select count(*) from pg_policy where polrelid = 'public.messages'::regclass
            and (polname like 'message_sessao_%' or polname like 'support_write\\_%');`),
    ).toBe("0");
  });
});
