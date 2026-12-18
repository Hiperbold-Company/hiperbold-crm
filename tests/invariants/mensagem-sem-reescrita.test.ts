import { describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

/**
 * Migration 1269 (D-258): a sessão do PostgREST não reescreve o histórico de `messages`.
 *
 * `messages` tem GRANT ALL para `authenticated` e a policy `messages_update` aceita o `agent`. Sem a
 * trava, um atendente mudava pela REST o corpo, a mídia, a direção e o autor de qualquer mensagem da
 * empresa. A trava é um gatilho INVOKER fechado por padrão, que só libera o que as rotas de sessão
 * gravam (ver o cabeçalho da migration). Provado no Postgres real, nas sessões que o PostgREST usa:
 *
 *   1. o agent (dono da conversa, então a RLS deixa a linha passar) NÃO muda `body` nem
 *      `media_storage_path` de mensagem recebida, nem `body` de saída alheia (nem da IA na fila), nem
 *      direção/autor da própria — erro, e não zero linhas;
 *   2. na MESMA sessão, o que a tela faz continua passando: ocultar (metadata), editar e apagar a
 *      própria saída, reenviar a saída de outra pessoa (status/external_id/erro), numerar as opções da
 *      própria saída ainda na fila, limpar a transcrição (LGPD) e reenviar o mesmo valor;
 *   3. `service_role` e a conexão direta mudam tudo.
 *
 * Roda via `pnpm test:db tests/invariants/mensagem-sem-reescrita.test.ts`.
 */

const MARCA = "SONDA|";
const U = (n: number) => `1269a000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = U(1);
const AGENTE = U(2);
const COLEGA = U(3);
const SESSAO = U(10);
const CONTATO = U(11);
const CONVERSA = U(12);
const RECEBIDA = U(20);
const PROPRIA = U(21);
const ALHEIA = U(22);
const NA_FILA = U(23);
const DA_IA_NA_FILA = U(24);
const MENSAGEM = "a sessão não pode reescrever o histórico da mensagem";
const MIDIA = `${ORG}/${CONVERSA}/original.jpg`;
const OUTRA_MIDIA = `${ORG}/${CONVERSA}/trocada.jpg`;

const comoAgente = `set local role authenticated;
  select set_config('request.jwt.claims', '{"sub":"${AGENTE}","role":"authenticated","aal":"aal1"}', true);`;
const comoServico = `set local role service_role;
  select set_config('request.jwt.claims', '{"role":"service_role"}', true);`;

const fixture = `
  insert into auth.users (id, email) values
    ('${AGENTE}', 'agente-i1269@invariant.test'),
    ('${COLEGA}', 'colega-i1269@invariant.test')
    on conflict (id) do nothing;
  insert into public.organizations (id, slug, legal_name, display_name)
    values ('${ORG}', 'i1269', 'i1269 LTDA', 'i1269') on conflict (id) do nothing;
  insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
    ('${AGENTE}', '${ORG}', 'agent', now()),
    ('${COLEGA}', '${ORG}', 'agent', now())
    on conflict do nothing;
  insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
    values ('${SESSAO}', '${ORG}', 'i1269', '\\x00'::bytea) on conflict (id) do nothing;
  insert into public.contacts (id, organization_id, display_name)
    values ('${CONTATO}', '${ORG}', 'Contato 1269') on conflict (id) do nothing;
  insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assignee_kind)
    values ('${CONVERSA}', '${ORG}', '${CONTATO}', '${SESSAO}', 'open', '${AGENTE}', 'user') on conflict (id) do nothing;
  insert into public.messages
    (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body,
     media_storage_path, media_derived_text, sent_via, sent_by_user_id, external_id) values
    ('${RECEBIDA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'image', 'inbound', 'received',
     'o que o cliente escreveu', '${MIDIA}', 'transcrição', 'crm', null, 'ext-recebida'),
    ('${PROPRIA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'outbound', 'sent',
     'o que o agente escreveu', null, null, 'user', '${AGENTE}', 'ext-propria'),
    ('${ALHEIA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'outbound', 'failed',
     'o que a colega escreveu', null, null, 'user', '${COLEGA}', 'ext-alheia'),
    ('${NA_FILA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'outbound', 'queued',
     'escolha uma opção', null, null, 'user', '${AGENTE}', null),
    ('${DA_IA_NA_FILA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'outbound', 'queued',
     'texto da IA', null, null, 'ai', null, null);
`;

function marcadas(saida: string): string[] {
  return saida
    .split("\n")
    .filter((l) => l.startsWith(MARCA))
    .map((l) => l.slice(MARCA.length));
}

function erroDe(script: string): string | null {
  try {
    sql(script);
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

/** UPDATE na sessão do agente; devolve quantas linhas mudou, ou lança o erro do banco. */
function comoAgenteMuda(dml: string): string[] {
  return marcadas(
    sql(`begin;
      ${fixture}
      ${comoAgente}
      with u as (${dml} returning 1) select '${MARCA}' || count(*) from u;
      rollback;`),
  );
}

function recusaDoAgente(dml: string): string | null {
  return erroDe(`begin;
    ${fixture}
    ${comoAgente}
    ${dml};
    rollback;`);
}

describe("1269: setup", () => {
  it("o gatilho existe, é INVOKER e não dá EXECUTE a anon/authenticated", () => {
    const linhas = marcadas(
      sql(`
        select '${MARCA}' || t.tgname || '|' || p.prosecdef::text
          || '|' || has_function_privilege('anon', p.oid, 'execute')::text
          || '|' || has_function_privilege('authenticated', p.oid, 'execute')::text
          || '|' || (pg_get_triggerdef(t.oid) like '%BEFORE UPDATE ON public.messages%')::text
          from pg_trigger t join pg_proc p on p.oid = t.tgfoid
         where t.tgrelid = 'public.messages'::regclass
           and t.tgname = 'trg_messages_sessao_nao_reescreve_historico';
      `),
    );
    expect(linhas).toEqual(["trg_messages_sessao_nao_reescreve_historico|false|false|false|true"]);
  });
});

describe("1269: o agent não reescreve o histórico", () => {
  it.each([
    ["body da mensagem recebida", `update public.messages set body = 'adulterado' where id = '${RECEBIDA}'`, "body"],
    [
      "media_storage_path da mensagem recebida (caminho válido no prefixo)",
      `update public.messages set media_storage_path = '${OUTRA_MIDIA}' where id = '${RECEBIDA}'`,
      "media_storage_path",
    ],
    ["status da mensagem recebida", `update public.messages set status = 'read' where id = '${RECEBIDA}'`, "status"],
    ["body da saída de outra pessoa", `update public.messages set body = 'adulterado' where id = '${ALHEIA}'`, "body"],
    ["edited_at da saída de outra pessoa", `update public.messages set edited_at = now() where id = '${ALHEIA}'`, "edited_at"],
    ["direction da própria saída", `update public.messages set direction = 'inbound' where id = '${PROPRIA}'`, "direction"],
    [
      "sent_by_user_id da própria saída",
      `update public.messages set sent_by_user_id = '${COLEGA}' where id = '${PROPRIA}'`,
      "sent_by_user_id",
    ],
    [
      "body de saída da IA ainda na fila (antes de sair ao cliente)",
      `update public.messages set body = 'adulterado' where id = '${DA_IA_NA_FILA}'`,
      "body",
    ],
    [
      "media_derived_text para outro texto",
      `update public.messages set media_derived_text = 'outra transcrição' where id = '${RECEBIDA}'`,
      "media_derived_text",
    ],
  ])("%s é recusado", (_nome, dml, coluna) => {
    const erro = recusaDoAgente(dml);
    expect(erro, `o agent conseguiu: ${_nome}`).not.toBeNull();
    expect(erro).toContain(MENSAGEM);
    expect(erro).toContain(`(coluna ${coluna})`);
  });

  it("misturar uma coluna liberada com uma travada também é recusado", () => {
    const erro = recusaDoAgente(
      `update public.messages set metadata = '{"crm_hidden_at":"x"}'::jsonb, body = 'adulterado' where id = '${RECEBIDA}'`,
    );
    expect(erro).toContain(MENSAGEM);
  });
});

describe("1269: na mesma sessão, o que a tela grava continua passando", () => {
  it.each([
    ["ocultar a recebida (metadata)", `update public.messages set metadata = '{"crm_hidden_at":"2026-12-18"}'::jsonb where id = '${RECEBIDA}'`],
    ["editar a própria saída (body + edited_at)", `update public.messages set body = 'corrigido', edited_at = now() where id = '${PROPRIA}'`],
    ["apagar a própria saída (revoked_at)", `update public.messages set revoked_at = now() where id = '${PROPRIA}'`],
    [
      "reenviar a saída de outra pessoa (status, erro, external_id, sent_at)",
      `update public.messages set status = 'queued', error_code = null, error_message = null, external_id = null, sent_at = now() where id = '${ALHEIA}'`,
    ],
    [
      "numerar as opções da própria saída ainda na fila (status + body + external_id + ack)",
      `update public.messages set status = 'sent', body = '1. Sim\n2. Não', external_id = 'ext-novo', ack = 0 where id = '${NA_FILA}'`,
    ],
    ["limpar a transcrição (LGPD)", `update public.messages set media_derived_text = null where id = '${RECEBIDA}'`],
    ["reenviar o mesmo valor", `update public.messages set body = body, direction = direction where id = '${RECEBIDA}'`],
  ])("%s", (_nome, dml) => {
    expect(comoAgenteMuda(dml)).toEqual(["1"]);
  });
});

describe("1269: o servidor muda tudo", () => {
  it("service_role reescreve body, mídia, direção e autor", () => {
    const linhas = marcadas(
      sql(`begin;
        ${fixture}
        ${comoServico}
        update public.messages
           set body = 'pelo servidor', media_storage_path = '${OUTRA_MIDIA}', status = 'read'
         where id = '${RECEBIDA}';
        update public.messages set direction = 'inbound', sent_by_user_id = '${COLEGA}' where id = '${PROPRIA}';
        reset role;
        select '${MARCA}' || body || '|' || media_storage_path || '|' || status from public.messages where id = '${RECEBIDA}';
        select '${MARCA}' || direction || '|' || sent_by_user_id from public.messages where id = '${PROPRIA}';
        rollback;`),
    );
    expect(linhas).toEqual([`pelo servidor|${OUTRA_MIDIA}|read`, `inbound|${COLEGA}`]);
  });

  it("a conexão direta (postgres) também", () => {
    const linhas = marcadas(
      sql(`begin;
        ${fixture}
        update public.messages set body = 'pela conexão direta' where id = '${ALHEIA}';
        select '${MARCA}' || body from public.messages where id = '${ALHEIA}';
        rollback;`),
    );
    expect(linhas).toEqual(["pela conexão direta"]);
  });
});
