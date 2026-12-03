import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

/**
 * Migration 1080 (D-240): o roteamento do webhook de uma conexão (`provider`, `waha_session_name`,
 * `webhook_path_token`, `webhook_secret_encrypted`) só é gravado pelo SERVIDOR. Provado no Postgres
 * real, nas sessões que o PostgREST usa:
 *
 *   1. o admin da organização (`authenticated`) NÃO muda nenhuma das quatro colunas (42501), e segue
 *      editando o resto da linha (controle: `display_name` no MESMO script, para o 42501 não ser
 *      confundido com a linha escondida pela RLS);
 *   2. o admin não INSERE linha com `provider = 'waha'` nem com `waha_session_name` (a linha de voz,
 *      que a rota de pareamento insere pela sessão, continua passando);
 *   3. `anon` não muda nada;
 *   4. `service_role` e a conexão direta gravam as quatro;
 *   5. a reserva da conexão por QR (`fn_reserve_channel_connection`, security definer chamada pela
 *      sessão do admin) continua criando a linha com nome de sessão e token;
 *   6. reaplicar a migration não quebra, e a limpeza do arquivo do webhook WAHA tira o token, troca a
 *      assinatura pelo hash e tira os cabeçalhos — sem tocar nas outras fontes e sem hash duplo.
 *
 * Roda via `pnpm test:db tests/invariants/roteamento-do-webhook-so-pelo-servidor.test.ts`.
 */

const MARCA = "SONDA|";
const U = (n: number) => `1080a000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = U(1);
const ADMIN = U(2);
const LINHA = U(10);
const LOG_WAHA = U(20);
const LOG_GENERICO = U(21);
const SESSAO = "org_1080a000_sonda";
const MENSAGEM = "o roteamento do webhook da conexão só pode ser gravado pelo servidor";

const migration = readFileSync(
  join(process.cwd(), "supabase/migrations/20261203120000_1080_roteamento_do_webhook_so_pelo_servidor.sql"),
  "utf8",
);

function linhasMarcadas(saida: string): string[] {
  return saida
    .split("\n")
    .filter((l) => l.startsWith(MARCA))
    .map((l) => l.slice(MARCA.length));
}
const servidor = (corpo: string) => linhasMarcadas(sql(corpo));
const comoAdmin = `set role authenticated;\nselect set_config('request.jwt.claims', '{"sub":"${ADMIN}","aal":"aal1"}', false);`;
const comoAnon = `set role anon;\nselect set_config('request.jwt.claims', '{"role":"anon"}', false);`;
const comoServico = `set role service_role;\nselect set_config('request.jwt.claims', '{"role":"service_role"}', false);`;

function erroDe(script: string): string | null {
  try {
    sql(script);
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

const fixture = `
  insert into public.organizations (id, slug, legal_name, display_name)
    values ('${ORG}', 'i1080-a', 'i1080 LTDA', 'i1080') on conflict (id) do nothing;
  insert into auth.users (id, email) values ('${ADMIN}', 'admin-i1080@invariant.test') on conflict (id) do nothing;
  insert into public.user_organizations (user_id, organization_id, role, accepted_at)
    values ('${ADMIN}', '${ORG}', 'admin', now()) on conflict do nothing;
`;

/** A conexão WAHA como o servidor a cria (conexão direta). */
const linhaWaha = `
  insert into public.channel_sessions (id, organization_id, provider, waha_session_name, webhook_path_token, webhook_secret_encrypted, display_name)
    values ('${LINHA}', '${ORG}', 'waha', '${SESSAO}', 'token1080original', '\\x0102'::bytea, 'Sonda 1080');
`;

const ESTADO = `select '${MARCA}' || provider || '|' || coalesce(waha_session_name, 'nulo') || '|' || webhook_path_token || '|' || encode(webhook_secret_encrypted, 'hex') || '|' || coalesce(display_name, 'nulo')
  from public.channel_sessions where id = '${LINHA}';`;
const ORIGINAL = `waha|${SESSAO}|token1080original|0102|Sonda 1080`;

const protegidas: Array<[string, string]> = [
  ["provider", `provider = 'uazapi', uazapi_instance_id = 'inst-1080', uazapi_base_url = 'https://x.exemplo.com'`],
  ["waha_session_name", `waha_session_name = 'default'`],
  ["webhook_path_token", `webhook_path_token = 'token-escolhido-pelo-admin'`],
  ["webhook_secret_encrypted", `webhook_secret_encrypted = '\\x0303'::bytea`],
];

describe("1080: setup", () => {
  it("o gatilho existe nas quatro colunas e a função é invoker, sem EXECUTE para anon", () => {
    const linhas = servidor(`
      select '${MARCA}' || t.tgname || '|' || (pg_get_triggerdef(t.oid) like '%UPDATE OF provider, waha_session_name, webhook_path_token, webhook_secret_encrypted%')::text
        || '|' || p.prosecdef::text || '|' || has_function_privilege('anon', p.oid, 'execute')::text
        from pg_trigger t join pg_proc p on p.oid = t.tgfoid
       where t.tgrelid = 'public.channel_sessions'::regclass
         and t.tgname = 'trg_channel_sessions_trava_roteamento_do_webhook';
    `);
    expect(linhas).toEqual(["trg_channel_sessions_trava_roteamento_do_webhook|true|false|false"]);
  });
});

describe("1080: o admin da organização NÃO muda o roteamento", () => {
  it.each(protegidas)("UPDATE de %s é recusado com 42501", (_nome, atribuicao) => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${linhaWaha}
      ${comoAdmin}
      update public.channel_sessions set ${atribuicao} where id = '${LINHA}';
      rollback;
    `);
    expect(erro, `o admin conseguiu gravar ${atribuicao}`).not.toBeNull();
    expect(erro).toContain(MENSAGEM);
  });

  it("controle: na MESMA sessão o admin edita outra coluna da linha (a RLS não esconde a linha)", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${linhaWaha}
      ${comoAdmin}
      with u as (update public.channel_sessions set display_name = 'Renomeada' where id = '${LINHA}' returning 1)
      select '${MARCA}editou|' || count(*) from u;
      with u as (update public.channel_sessions set waha_session_name = waha_session_name, provider = provider where id = '${LINHA}' returning 1)
      select '${MARCA}mesmo_valor|' || count(*) from u;
      reset role;
      ${ESTADO}
      rollback;
    `);
    expect(linhas).toEqual(["editou|1", "mesmo_valor|1", `waha|${SESSAO}|token1080original|0102|Renomeada`]);
  });

  it("a linha não muda quando a tentativa é recusada", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${linhaWaha}
      ${comoAdmin}
      do $$
      begin
        begin
          update public.channel_sessions set waha_session_name = 'default', webhook_path_token = 'outro' where id = '${LINHA}';
        exception when insufficient_privilege then
          null;
        end;
      end
      $$;
      reset role;
      ${ESTADO}
      rollback;
    `);
    expect(linhas).toEqual([ORIGINAL]);
  });

  it("INSERT de linha WAHA com nome de sessão é recusado (o admin reivindicaria uma sessão sem linha)", () => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${comoAdmin}
      insert into public.channel_sessions (organization_id, provider, waha_session_name, webhook_secret_encrypted)
        values ('${ORG}', 'waha', 'default', '\\x00'::bytea);
      rollback;
    `);
    expect(erro).toContain(MENSAGEM);
  });

  it("INSERT com waha_session_name em outro provider também é recusado", () => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${comoAdmin}
      insert into public.channel_sessions (organization_id, provider, wacalls_session_id, waha_session_name, webhook_secret_encrypted)
        values ('${ORG}', 'wacalls', 'wc-1080', 'default', '\\x00'::bytea);
      rollback;
    `);
    expect(erro).toContain(MENSAGEM);
  });

  it("controle: a linha de voz que a rota de pareamento insere pela sessão continua passando", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${comoAdmin}
      with i as (
        insert into public.channel_sessions (organization_id, provider, wacalls_session_id, status, webhook_secret_encrypted)
          values ('${ORG}', 'wacalls', 'wc-1080-ok', 'STARTING', '\\x00'::bytea) returning 1)
      select '${MARCA}inseriu|' || count(*) from i;
      rollback;
    `);
    expect(linhas).toEqual(["inseriu|1"]);
  });
});

describe("1080: anon não muda nada", () => {
  it.each(protegidas)("UPDATE de %s por anon deixa a linha intacta", (_nome, atribuicao) => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${linhaWaha}
      ${comoAnon}
      do $$
      begin
        begin
          update public.channel_sessions set ${atribuicao} where id = '${LINHA}';
        exception when insufficient_privilege then
          null;
        end;
      end
      $$;
      reset role;
      ${ESTADO}
      rollback;
    `);
    expect(linhas).toEqual([ORIGINAL]);
  });
});

describe("1080: o servidor grava o roteamento", () => {
  it("service_role muda as quatro colunas", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${linhaWaha}
      ${comoServico}
      update public.channel_sessions
         set waha_session_name = 'org_1080a000_renomeada', webhook_path_token = 'token1080novo', webhook_secret_encrypted = '\\x0404'::bytea
       where id = '${LINHA}';
      update public.channel_sessions
         set provider = 'uazapi', uazapi_instance_id = 'inst-1080', uazapi_base_url = 'https://x.exemplo.com'
       where id = '${LINHA}';
      reset role;
      ${ESTADO}
      rollback;
    `);
    expect(linhas).toEqual(["uazapi|org_1080a000_renomeada|token1080novo|0404|Sonda 1080"]);
  });

  it("a conexão direta (sem SET ROLE) também grava", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${linhaWaha}
      update public.channel_sessions set webhook_path_token = 'token1080direto' where id = '${LINHA}';
      ${ESTADO}
      rollback;
    `);
    expect(linhas).toEqual([`waha|${SESSAO}|token1080direto|0102|Sonda 1080`]);
  });

  it("a reserva da conexão por QR (security definer chamada pela sessão do admin) segue criando a linha WAHA", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${comoAdmin}
      select '${MARCA}' || ((r -> 'channel' ->> 'waha_session_name') is not null)::text
                        || '|' || ((r -> 'channel' ->> 'webhook_path_token') is not null)::text
                        || '|' || (r -> 'channel' ->> 'provider')
        from (select public.fn_reserve_channel_connection('${ORG}'::uuid, '${U(30)}'::uuid, repeat('a', 64), 'Sonda', false) as r) x;
      rollback;
    `);
    expect(linhas).toEqual(["true|true|waha"]);
  });
});

describe("1080: reaplicar e limpar o arquivo do webhook WAHA", () => {
  const logs = `
    insert into public.webhook_events_log (id, organization_id, provider, webhook_path_token, headers, raw_body, signature_header)
      values
        ('${LOG_WAHA}', '${ORG}', 'waha', 'token1080original',
         '{"x-webhook-hmac":"assinatura-crua","x-api-key":"chave","content-type":"application/json"}'::jsonb,
         '{"event":"message"}', 'assinatura-crua'),
        ('${LOG_GENERICO}', '${ORG}', 'generic', 'token-da-captacao',
         '{"x-webhook-hmac":"outra"}'::jsonb, '{}', 'outra');
  `;
  const leitura = `
    select '${MARCA}' || provider || '|' || coalesce(webhook_path_token, 'nulo') || '|' || coalesce(signature_header, 'nulo') || '|' || headers::text
      from public.webhook_events_log where id in ('${LOG_WAHA}', '${LOG_GENERICO}') order by provider;
  `;
  const hash = "sha256:" + createHash("sha256").update("assinatura-crua", "utf8").digest("hex");

  it("a migration reaplica sem erro, limpa só o WAHA e não faz hash do hash", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${logs}
      ${migration}
      ${migration}
      ${leitura}
      select '${MARCA}gatilhos|' || count(*) from pg_trigger
       where tgrelid = 'public.channel_sessions'::regclass and tgname = 'trg_channel_sessions_trava_roteamento_do_webhook';
      rollback;
    `);
    expect(linhas).toEqual([
      `generic|token-da-captacao|outra|{"x-webhook-hmac": "outra"}`,
      `waha|nulo|${hash}|{"content-type": "application/json"}`,
      "gatilhos|1",
    ]);
  });
});
