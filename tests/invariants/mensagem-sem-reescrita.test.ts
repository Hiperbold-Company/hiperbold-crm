import { describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

/**
 * Migration 1269 (D-258): a sessão do PostgREST não reescreve o histórico de `messages`.
 *
 * `messages` tem GRANT ALL para `authenticated`, e as policies de escrita aceitam o `agent`. Sem a
 * trava, um atendente mudava pela REST o corpo, a mídia, a direção e o autor de qualquer mensagem da
 * empresa, apagava uma e reinseria outra no lugar, e inseria uma "recebida" falsa. A 1269 fecha:
 *
 *   - UPDATE por gatilho INVOKER fechado por padrão, coluna a coluna e chave a chave do `metadata`;
 *   - INSERT pela restritiva `message_sessao_insere_so_a_propria_saida`;
 *   - DELETE pela restritiva `message_sessao_apaga_so_o_eco`.
 *
 * Cada recusa tem, na MESMA sessão, o controle do que a tela grava de fato (ver o cabeçalho da
 * migration), para o vermelho não ser "a sessão não escreve nada". E `service_role` e a conexão
 * direta seguem gravando tudo.
 *
 * Sabotagens que deixam este arquivo vermelho:
 *   - apagar o gatilho ou torná-lo `security definer` → todas as recusas de UPDATE e o caso de setup;
 *   - liberar `body` sem `queued`/`sending` → "body da própria saída já enviada";
 *   - liberar a entrega sem `sent_via in ('user','crm')` → "status de saída da IA";
 *   - devolver `edited_at`/`revoked_at` às liberadas → os dois casos dessas colunas;
 *   - liberar `media_derived_text` sem o corpo anonimizado → "transcrição de mensagem não anonimizada";
 *   - voltar a liberar o `metadata` inteiro → os casos `metadata.*`;
 *   - tirar o papel de gerente do ocultar → "agent oculta recebida";
 *   - apagar as restritivas de INSERT/DELETE → as recusas de INSERT e DELETE.
 *
 * Roda via `pnpm test:db tests/invariants/mensagem-sem-reescrita.test.ts`.
 */

const MARCA = "SONDA|";
const U = (n: number) => `1269a000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = U(1);
const AGENTE = U(2);
const COLEGA = U(3);
const GERENTE = U(4);
const SESSAO = U(10);
const CONTATO = U(11);
const CONTATO_DA_COLEGA = U(14);
const CONVERSA = U(12);
/** Conversa da colega: numa empresa `visibility_mode = own` o agente não a enxerga. */
const CONVERSA_DA_COLEGA = U(13);
const RECEBIDA = U(20);
const PROPRIA = U(21);
const ALHEIA = U(22);
const NA_FILA = U(23);
const DA_IA_NA_FILA = U(24);
const ANONIMIZADA = U(25);
const ECO = U(26);
const NOVA = U(30);
const MENSAGEM = "a sessão não pode reescrever o histórico da mensagem";
const RLS = "row-level security";
const MIDIA = `${ORG}/${CONVERSA}/original.jpg`;
const OUTRA_MIDIA = `${ORG}/${CONVERSA}/trocada.jpg`;

const como = (quem: string) => `set local role authenticated;
  select set_config('request.jwt.claims', '{"sub":"${quem}","role":"authenticated","aal":"aal2"}', true);`;
const comoServico = `set local role service_role;
  select set_config('request.jwt.claims', '{"role":"service_role"}', true);`;

const fixture = `
  insert into auth.users (id, email) values
    ('${AGENTE}', 'agente-i1269@invariant.test'),
    ('${COLEGA}', 'colega-i1269@invariant.test'),
    ('${GERENTE}', 'gerente-i1269@invariant.test')
    on conflict (id) do nothing;
  insert into public.organizations (id, slug, legal_name, display_name, settings)
    values ('${ORG}', 'i1269', 'i1269 LTDA', 'i1269', '{"visibility_mode":"own"}'::jsonb) on conflict (id) do nothing;
  insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
    ('${AGENTE}', '${ORG}', 'agent', now()),
    ('${COLEGA}', '${ORG}', 'agent', now()),
    ('${GERENTE}', '${ORG}', 'manager', now())
    on conflict do nothing;
  insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
    values ('${SESSAO}', '${ORG}', 'i1269', '\\x00'::bytea) on conflict (id) do nothing;
  insert into public.contacts (id, organization_id, display_name) values
    ('${CONTATO}', '${ORG}', 'Contato 1269'),
    ('${CONTATO_DA_COLEGA}', '${ORG}', 'Contato da colega 1269')
    on conflict (id) do nothing;
  insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assignee_kind) values
    ('${CONVERSA}', '${ORG}', '${CONTATO}', '${SESSAO}', 'open', '${AGENTE}', 'user'),
    ('${CONVERSA_DA_COLEGA}', '${ORG}', '${CONTATO_DA_COLEGA}', '${SESSAO}', 'open', '${COLEGA}', 'user')
    on conflict (id) do nothing;
  insert into public.messages
    (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body,
     media_storage_path, media_derived_text, sent_via, sent_by_user_id, external_id) values
    ('${RECEBIDA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'image', 'inbound', 'received',
     'o que o cliente escreveu', '${MIDIA}', 'transcrição', 'external_device', null, 'ext-recebida'),
    ('${ANONIMIZADA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'audio', 'inbound', 'received',
     '[mensagem anonimizada]', null, 'transcrição que sobrou', 'external_device', null, 'ext-anonimizada'),
    ('${PROPRIA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'outbound', 'sent',
     'o que o agente escreveu', null, null, 'user', '${AGENTE}', 'ext-propria'),
    ('${ALHEIA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'outbound', 'failed',
     'o que a colega escreveu', null, null, 'user', '${COLEGA}', 'ext-alheia'),
    ('${NA_FILA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'outbound', 'queued',
     'escolha uma opção', null, null, 'user', '${AGENTE}', null),
    ('${DA_IA_NA_FILA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'outbound', 'queued',
     'texto da IA', null, null, 'ai', null, null),
    ('${ECO}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'outbound', 'sent',
     'o que o agente escreveu', null, null, 'external_device', null, 'eco-do-envio');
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

/** DML na sessão de `quem`; devolve quantas linhas afetou, ou lança o erro do banco. */
function afeta(quem: string, dml: string): string[] {
  return marcadas(
    sql(`begin;
      ${fixture}
      ${como(quem)}
      with u as (${dml} returning 1) select '${MARCA}' || count(*) from u;
      rollback;`),
  );
}

function recusa(quem: string, dml: string): string | null {
  return erroDe(`begin;
    ${fixture}
    ${como(quem)}
    ${dml};
    rollback;`);
}

const saidaDe = (id: string, conversa: string, autor: string, extra = { direction: "outbound", sent_via: "user" }) =>
  `insert into public.messages (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via, sent_by_user_id)
   values ('${id}', '${ORG}', '${conversa}', '${SESSAO}', '${conversa === CONVERSA ? CONTATO : CONTATO_DA_COLEGA}', 'text', '${extra.direction}', 'queued', 'nova', '${extra.sent_via}', '${autor}')`;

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

  it("as duas restritivas existem, para authenticated", () => {
    const linhas = marcadas(
      sql(`
        select '${MARCA}' || policyname || '|' || permissive || '|' || cmd || '|' || roles::text
          from pg_policies
         where schemaname = 'public' and tablename = 'messages'
           and policyname in ('message_sessao_insere_so_a_propria_saida', 'message_sessao_apaga_so_o_eco')
         order by policyname;
      `),
    );
    expect(linhas).toEqual([
      "message_sessao_apaga_so_o_eco|RESTRICTIVE|DELETE|{authenticated}",
      "message_sessao_insere_so_a_propria_saida|RESTRICTIVE|INSERT|{authenticated}",
    ]);
  });
});

describe("1269 UPDATE: a sessão não reescreve o histórico", () => {
  it.each([
    ["body da recebida", AGENTE, `update public.messages set body = 'adulterado' where id = '${RECEBIDA}'`, "body"],
    [
      "media_storage_path da recebida (caminho válido no prefixo)",
      AGENTE,
      `update public.messages set media_storage_path = '${OUTRA_MIDIA}' where id = '${RECEBIDA}'`,
      "media_storage_path",
    ],
    ["status da recebida", AGENTE, `update public.messages set status = 'read' where id = '${RECEBIDA}'`, "status"],
    ["body da saída de outra pessoa", AGENTE, `update public.messages set body = 'adulterado' where id = '${ALHEIA}'`, "body"],
    ["body da própria saída já enviada", AGENTE, `update public.messages set body = 'reescrito' where id = '${PROPRIA}'`, "body"],
    ["edited_at da própria saída", AGENTE, `update public.messages set edited_at = now() where id = '${PROPRIA}'`, "edited_at"],
    ["revoked_at da própria saída", AGENTE, `update public.messages set revoked_at = now() where id = '${PROPRIA}'`, "revoked_at"],
    ["body de saída da IA na fila", AGENTE, `update public.messages set body = 'adulterado' where id = '${DA_IA_NA_FILA}'`, "body"],
    ["status de saída da IA (o vigia a reenviaria)", AGENTE, `update public.messages set status = 'failed' where id = '${DA_IA_NA_FILA}'`, "status"],
    ["direction da própria saída", AGENTE, `update public.messages set direction = 'inbound' where id = '${PROPRIA}'`, "direction"],
    ["sent_by_user_id da própria saída", AGENTE, `update public.messages set sent_by_user_id = '${COLEGA}' where id = '${PROPRIA}'`, "sent_by_user_id"],
    [
      "transcrição de mensagem não anonimizada, para nulo",
      AGENTE,
      `update public.messages set media_derived_text = null where id = '${RECEBIDA}'`,
      "media_derived_text",
    ],
    [
      "transcrição de mensagem anonimizada, para outro texto",
      AGENTE,
      `update public.messages set media_derived_text = 'outra' where id = '${ANONIMIZADA}'`,
      "media_derived_text",
    ],
    [
      "chave de metadata fora da lista",
      AGENTE,
      `update public.messages set metadata = metadata || '{"group_sender":"forjado"}'::jsonb where id = '${PROPRIA}'`,
      "metadata.group_sender",
    ],
    [
      "agent oculta recebida (ocultar é do gerente)",
      AGENTE,
      `update public.messages set metadata = metadata || '{"crm_hidden_at":"2026-12-18"}'::jsonb where id = '${RECEBIDA}'`,
      "metadata.crm_hidden_at",
    ],
    [
      "gerente oculta uma SAÍDA (ocultar é só de recebida)",
      GERENTE,
      `update public.messages set metadata = metadata || '{"crm_hidden_at":"2026-12-18"}'::jsonb where id = '${PROPRIA}'`,
      "metadata.crm_hidden_at",
    ],
    [
      "queued_reason em saída da IA",
      AGENTE,
      `update public.messages set metadata = metadata || '{"queued_reason":"x"}'::jsonb where id = '${DA_IA_NA_FILA}'`,
      "metadata.queued_reason",
    ],
    [
      "interactive na própria saída já enviada",
      AGENTE,
      `update public.messages set metadata = metadata || '{"interactive":{}}'::jsonb where id = '${PROPRIA}'`,
      "metadata.interactive",
    ],
  ])("%s é recusado", (_nome, quem, dml, coluna) => {
    const erro = recusa(quem, dml);
    expect(erro, `a sessão conseguiu: ${_nome}`).not.toBeNull();
    expect(erro).toContain(MENSAGEM);
    expect(erro).toContain(`(coluna ${coluna})`);
  });

  it("misturar uma coluna liberada com uma travada também é recusado", () => {
    const erro = recusa(
      AGENTE,
      `update public.messages set status = 'queued', body = 'adulterado' where id = '${ALHEIA}'`,
    );
    expect(erro).toContain(MENSAGEM);
  });
});

describe("1269 UPDATE: na mesma sessão, o que as rotas gravam continua passando", () => {
  it.each([
    [
      "gerente oculta a recebida (crm_hidden_at/by)",
      GERENTE,
      `update public.messages set metadata = metadata || '{"crm_hidden_at":"2026-12-18","crm_hidden_by":"${GERENTE}"}'::jsonb where id = '${RECEBIDA}'`,
    ],
    [
      "reenviar a saída de outra pessoa (status, erro, external_id, sent_at, queued_reason)",
      AGENTE,
      `update public.messages set status = 'queued', error_code = null, error_message = null, external_id = null,
         sent_at = now(), metadata = metadata || '{"queued_reason":"channel_session_not_working"}'::jsonb where id = '${ALHEIA}'`,
    ],
    [
      "pular pela agenda (status, erro e pulo_da_agenda)",
      AGENTE,
      `update public.messages set status = 'failed', error_code = 'compromisso_na_agenda',
         metadata = metadata || '{"pulo_da_agenda":{"motivo":"x"}}'::jsonb where id = '${ALHEIA}'`,
    ],
    [
      "numerar as opções da própria saída na fila (status, body, external_id, ack, interactive)",
      AGENTE,
      `update public.messages set status = 'sent', body = '1. Sim\n2. Não', external_id = 'ext-novo', ack = 0,
         metadata = metadata || '{"interactive":{"entrega":"texto_numerado"}}'::jsonb where id = '${NA_FILA}'`,
    ],
    ["limpar a transcrição da mensagem anonimizada (LGPD)", AGENTE, `update public.messages set media_derived_text = null where id = '${ANONIMIZADA}'`],
    [
      "regravar o mesmo valor",
      AGENTE,
      `update public.messages set body = body, direction = direction, metadata = metadata where id = '${RECEBIDA}'`,
    ],
  ])("%s", (_nome, quem, dml) => {
    expect(afeta(quem, dml)).toEqual(["1"]);
  });
});

describe("1269 INSERT: a sessão só insere a própria saída, em conversa que enxerga", () => {
  it.each([
    [
      "recebida forjada",
      `insert into public.messages (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, body)
       values ('${NOVA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'inbound', 'o cliente nunca disse isto')`,
    ],
    ["saída em nome da colega", saidaDe(NOVA, CONVERSA, COLEGA)],
    ["saída carimbada como da IA", saidaDe(NOVA, CONVERSA, AGENTE, { direction: "outbound", sent_via: "ai" })],
    ["a própria saída em conversa que o agente não enxerga", saidaDe(NOVA, CONVERSA_DA_COLEGA, AGENTE)],
  ])("%s é recusada pela RLS", (_nome, dml) => {
    const erro = recusa(AGENTE, dml);
    expect(erro, `a sessão inseriu: ${_nome}`).not.toBeNull();
    expect(erro).toContain(RLS);
  });

  it("controle: a própria saída na conversa que enxerga entra (é o que o envio grava)", () => {
    expect(afeta(AGENTE, saidaDe(NOVA, CONVERSA, AGENTE))).toEqual(["1"]);
  });
});

describe("1269 DELETE: a sessão só apaga o eco do próprio envio", () => {
  it.each([
    ["a recebida", RECEBIDA],
    ["a própria saída (apagar e reinserir com outro texto)", PROPRIA],
    ["a saída da colega", ALHEIA],
  ])("%s não é apagada (zero linhas)", (_nome, id) => {
    expect(afeta(AGENTE, `delete from public.messages where id = '${id}'`)).toEqual(["0"]);
  });

  it("controle: o eco external_device de saída é apagado", () => {
    expect(afeta(AGENTE, `delete from public.messages where id = '${ECO}'`)).toEqual(["1"]);
  });
});

describe("1269: o servidor grava tudo", () => {
  it("service_role reescreve, insere recebida e apaga", () => {
    const linhas = marcadas(
      sql(`begin;
        ${fixture}
        ${comoServico}
        update public.messages
           set body = 'pelo servidor', media_storage_path = '${OUTRA_MIDIA}', status = 'read',
               metadata = '{"group_sender":"do servidor"}'::jsonb
         where id = '${RECEBIDA}';
        update public.messages set direction = 'inbound', sent_by_user_id = '${COLEGA}', edited_at = now() where id = '${PROPRIA}';
        insert into public.messages (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, body)
          values ('${NOVA}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'text', 'inbound', 'do canal');
        delete from public.messages where id = '${ALHEIA}';
        reset role;
        select '${MARCA}' || body || '|' || media_storage_path || '|' || status || '|' || (metadata->>'group_sender')
          from public.messages where id = '${RECEBIDA}';
        select '${MARCA}' || direction || '|' || sent_by_user_id || '|' || (edited_at is not null)::text
          from public.messages where id = '${PROPRIA}';
        select '${MARCA}' || count(*) from public.messages where id in ('${NOVA}', '${ALHEIA}');
        rollback;`),
    );
    expect(linhas).toEqual([`pelo servidor|${OUTRA_MIDIA}|read|do servidor`, `inbound|${COLEGA}|true`, "1"]);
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
