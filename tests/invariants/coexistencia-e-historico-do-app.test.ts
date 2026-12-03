import { describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

/**
 * Migration 1090 (D-172), provada no Postgres real, nas sessões que o PostgREST usa:
 *
 *   1. o admin da organização (`authenticated`) e `anon` NÃO mudam `channel_sessions.meta_coexistencia`
 *      (42501, gatilho próprio), e o admin segue editando o resto da linha — o controle no MESMO
 *      script mostra que a recusa não é a RLS escondendo a linha; o servidor (`service_role`) grava;
 *   2. `authenticated` não lê nem escreve `meta_historico_lotes` (só o servidor) — e o servidor lê;
 *   3. a mensagem com `metadata.historico_importado = 'true'` (o que a rodada grava) não gera
 *      `message.received`; a mesma mensagem sem a chave gera (controle, para o "não" não ser vacuidade).
 *
 * Roda via `pnpm test:db tests/invariants/coexistencia-e-historico-do-app.test.ts`.
 */

const MARCA = "SONDA|";
const U = (n: number) => `1090a000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = U(1);
const ADMIN = U(2);
const SESSAO = U(10);
const CONTATO = U(20);
const CONVERSA = U(21);
const MENSAGEM_DA_TRAVA = "a coexistência do número só pode ser gravada pelo servidor";

const marcadas = (saida: string) =>
  saida
    .split("\n")
    .filter((l) => l.startsWith(MARCA))
    .map((l) => l.slice(MARCA.length));
const servidor = (corpo: string) => marcadas(sql(corpo));
function erroDe(script: string): string | null {
  try {
    sql(script);
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

const comoAdmin = `set role authenticated;\nselect set_config('request.jwt.claims', '{"sub":"${ADMIN}","aal":"aal1"}', false);`;
const comoAnon = `set role anon;\nselect set_config('request.jwt.claims', '{"role":"anon"}', false);`;
const comoServico = `set role service_role;\nselect set_config('request.jwt.claims', '{"role":"service_role"}', false);`;

const fixture = `
  insert into public.organizations (id, slug, legal_name, display_name)
    values ('${ORG}', 'i1090-a', 'i1090 LTDA', 'i1090') on conflict (id) do nothing;
  insert into auth.users (id, email) values ('${ADMIN}', 'admin-i1090@invariant.test') on conflict (id) do nothing;
  insert into public.user_organizations (user_id, organization_id, role, accepted_at)
    values ('${ADMIN}', '${ORG}', 'admin', now()) on conflict do nothing;
  insert into public.channel_sessions (id, organization_id, provider, meta_phone_number_id, display_name, webhook_secret_encrypted)
    values ('${SESSAO}', '${ORG}', 'meta_cloud', '1090555000', 'Sonda 1090', '\\x0102'::bytea);
`;

const ESTADO = `select '${MARCA}' || meta_coexistencia::text || '|' || coalesce(display_name, 'nulo')
  from public.channel_sessions where id = '${SESSAO}';`;

describe("1090: setup", () => {
  it("a coluna nasce false, o gatilho existe e a função é invoker, sem EXECUTE para anon", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${ESTADO}
      select '${MARCA}' || t.tgname || '|' || p.prosecdef::text || '|' || has_function_privilege('anon', p.oid, 'execute')::text
        from pg_trigger t join pg_proc p on p.oid = t.tgfoid
       where t.tgrelid = 'public.channel_sessions'::regclass and t.tgname = 'trg_channel_sessions_trava_coexistencia';
      rollback;
    `);
    expect(linhas).toEqual(["false|Sonda 1090", "trg_channel_sessions_trava_coexistencia|false|false"]);
  });
});

describe("1090: a marca de coexistência só pelo servidor", () => {
  it.each([
    ["ligar", "true"],
    ["desligar", "false"],
  ])("o admin não consegue %s a marca (42501)", (_nome, valor) => {
    const erro = erroDe(`
      begin;
      ${fixture}
      update public.channel_sessions set meta_coexistencia = ${valor === "true" ? "false" : "true"} where id = '${SESSAO}';
      ${comoAdmin}
      update public.channel_sessions set meta_coexistencia = ${valor} where id = '${SESSAO}';
      rollback;
    `);
    expect(erro, "o admin gravou a marca de coexistência").not.toBeNull();
    expect(erro).toContain(MENSAGEM_DA_TRAVA);
  });

  it("controle: na MESMA sessão o admin edita outra coluna (a RLS não esconde a linha)", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${comoAdmin}
      with u as (update public.channel_sessions set display_name = 'Renomeada' where id = '${SESSAO}' returning 1)
      select '${MARCA}editou|' || count(*) from u;
      with u as (update public.channel_sessions set meta_coexistencia = meta_coexistencia where id = '${SESSAO}' returning 1)
      select '${MARCA}mesmo_valor|' || count(*) from u;
      reset role;
      ${ESTADO}
      rollback;
    `);
    expect(linhas).toEqual(["editou|1", "mesmo_valor|1", "false|Renomeada"]);
  });

  it("anon não muda a marca", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${comoAnon}
      do $$ begin
        update public.channel_sessions set meta_coexistencia = true where id = '${SESSAO}';
      exception when others then null; end $$;
      reset role;
      ${ESTADO}
      rollback;
    `);
    expect(linhas).toEqual(["false|Sonda 1090"]);
  });

  it("o servidor (service_role) liga a marca", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${comoServico}
      update public.channel_sessions set meta_coexistencia = true where id = '${SESSAO}';
      reset role;
      ${ESTADO}
      rollback;
    `);
    expect(linhas).toEqual(["true|Sonda 1090"]);
  });
});

describe("1090: os lotes do histórico são só do servidor", () => {
  const lote = `insert into public.meta_historico_lotes (organization_id, channel_session_id, phone_number_id, payload)
    values ('${ORG}', '${SESSAO}', '1090555000', '{"history":[]}'::jsonb);`;

  it("authenticated não LÊ os lotes (nem os da própria organização)", () => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${lote}
      ${comoAdmin}
      select count(*) from public.meta_historico_lotes;
      rollback;
    `);
    expect(erro).toContain("permission denied");
  });

  it("authenticated não ESCREVE lote", () => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${comoAdmin}
      ${lote}
      rollback;
    `);
    expect(erro).toContain("permission denied");
  });

  it("anon não lê os lotes", () => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${comoAnon}
      select count(*) from public.meta_historico_lotes;
      rollback;
    `);
    expect(erro).toContain("permission denied");
  });

  it("controle: o servidor grava e lê; a RLS está ligada", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${comoServico}
      ${lote}
      select '${MARCA}' || count(*) from public.meta_historico_lotes where organization_id = '${ORG}';
      reset role;
      select '${MARCA}rls|' || relrowsecurity::text from pg_class where oid = 'public.meta_historico_lotes'::regclass;
      rollback;
    `);
    expect(linhas).toEqual(["1", "rls|true"]);
  });
});

describe("1090: a reentrega do lote não vira linha nova, e o lote não passa de 30 dias", () => {
  const comHash = (hash: string, org = ORG) => `insert into public.meta_historico_lotes
      (organization_id, channel_session_id, phone_number_id, payload, payload_sha256)
    values ('${org}', '${SESSAO}', '1090555000', '{"history":[]}'::jsonb, '${hash}');`;

  it("⭐ o mesmo hash na mesma organização: 23505 (a captura trata como já capturado)", () => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${comoServico}
      ${comHash("aaa")}
      ${comHash("aaa")}
      rollback;
    `);
    expect(erro).toMatch(/duplicate key|meta_historico_lotes_hash_unique/);
  });

  it("controle: hashes diferentes entram, e lote sem hash não colide com outro sem hash", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${comoServico}
      ${comHash("aaa")}
      ${comHash("bbb")}
      insert into public.meta_historico_lotes (organization_id, channel_session_id, payload) values ('${ORG}', '${SESSAO}', '{}'::jsonb);
      insert into public.meta_historico_lotes (organization_id, channel_session_id, payload) values ('${ORG}', '${SESSAO}', '{}'::jsonb);
      select '${MARCA}' || count(*) from public.meta_historico_lotes where organization_id = '${ORG}';
      rollback;
    `);
    expect(linhas).toEqual(["4"]);
  });

  it("⭐ a poda apaga o lote de 31 dias, processado ou não, e poupa o de 29 — mesmo pedindo 1 dia (piso)", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      insert into public.meta_historico_lotes (organization_id, channel_session_id, payload, payload_sha256, recebido_em, processado_em)
        values ('${ORG}', '${SESSAO}', '{}'::jsonb, 'velho-feito', now() - interval '31 days', now() - interval '30 days'),
               ('${ORG}', '${SESSAO}', '{"history":[]}'::jsonb, 'velho-pendente', now() - interval '31 days', null),
               ('${ORG}', '${SESSAO}', '{"history":[]}'::jsonb, 'novo', now() - interval '29 days', null);
      ${comoServico}
      select '${MARCA}apagou|' || public.fn_podar_lotes_do_historico(1, 1000);
      select '${MARCA}ficou|' || string_agg(payload_sha256, ',') from public.meta_historico_lotes where organization_id = '${ORG}';
      rollback;
    `);
    expect(linhas).toEqual(["apagou|2", "ficou|novo"]);
  });

  it("anon e authenticated não executam a poda", () => {
    for (const papel of [comoAnon, comoAdmin]) {
      const erro = erroDe(`
        begin;
        ${fixture}
        ${papel}
        select public.fn_podar_lotes_do_historico(30, 10);
        rollback;
      `);
      expect(erro).toContain("permission denied");
    }
  });
});

describe("1090: a mensagem importada do histórico não acorda ninguém", () => {
  const mensagem = (id: string, metadata: string) => `
    insert into public.messages
      (id, organization_id, conversation_id, channel_session_id, contact_id, external_id, type, direction, status, sent_via, body, sent_at, metadata)
    values ('${id}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'wamid.${id}', 'text', 'inbound', 'delivered', 'external_device', 'oi', clock_timestamp(), '${metadata}'::jsonb);`;
  const base = `
    ${fixture}
    insert into public.contacts (id, organization_id, display_name) values ('${CONTATO}', '${ORG}', 'Sonda 1090');
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
      values ('${CONVERSA}', '${ORG}', '${CONTATO}', '${SESSAO}', 'closed');
  `;
  const recebidos = (id: string) =>
    `select '${MARCA}' || count(*) from public.event_log where organization_id = '${ORG}' and entity_id = '${id}' and event_type = 'message.received';`;

  it("historico_importado = 'true': zero message.received; sem a chave: um (controle)", () => {
    const IMPORTADA = U(30);
    const AO_VIVO = U(31);
    const linhas = servidor(`
      begin;
      ${base}
      ${mensagem(IMPORTADA, '{"historico_importado":"true","from_business_app":true}')}
      ${recebidos(IMPORTADA)}
      ${mensagem(AO_VIVO, "{}")}
      ${recebidos(AO_VIVO)}
      rollback;
    `);
    expect(linhas).toEqual(["0", "1"]);
  });
});
