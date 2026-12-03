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
 * As migrations 1081 e 1082 estendem o mesmo gatilho (demais chaves de roteamento; desarquivar) — ver
 * os blocos próprios no fim do arquivo.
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

const migration1082 = readFileSync(
  join(process.cwd(), "supabase/migrations/20261203170000_1082_desarquivar_conexao_so_pelo_servidor.sql"),
  "utf8",
);
const migration1081 = readFileSync(
  join(process.cwd(), "supabase/migrations/20261203150000_1081_demais_chaves_de_roteamento_so_pelo_servidor.sql"),
  "utf8",
);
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

  // Até a 1081 este caso era o controle "a linha de voz que a rota de pareamento insere pela sessão
  // continua passando". Desde a 1081 (D-249) `wacalls_session_id` também é chave de roteamento: a rota
  // de pareamento grava pelo cliente de serviço, e a sessão é recusada.
  it("1081: a linha de voz com wacalls_session_id inserida pela sessão é recusada", () => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${comoAdmin}
      insert into public.channel_sessions (organization_id, provider, wacalls_session_id, status, webhook_secret_encrypted)
        values ('${ORG}', 'wacalls', 'wc-1080-ok', 'STARTING', '\\x00'::bytea);
      rollback;
    `);
    expect(erro).toContain(MENSAGEM);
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

/**
 * Migration 1081 (D-249 item 1): o mesmo ataque pelas demais chaves de roteamento. O admin não grava,
 * na própria linha, a conta do Instagram/Messenger (`meta_social_account_id` + `meta_social_platform`,
 * pelas quais o webhook único acha a conexão), a sessão de voz (`wacalls_session_id`, pela qual a ponte
 * de eventos acha a organização), o número do canal parceiro (`datafy_phone_number_id`) nem a instância
 * UAZAPI (`uazapi_instance_id`) de outra organização. `zernio_account_id`/`meta_phone_number_id` são
 * da 9093/9104 (`canal-ligacao-ao-provedor-e-do-servidor`) e `uazapi_base_url` da 0914.
 */
const chaves1081: Array<[string, string]> = [
  ["meta_social_account_id", `meta_social_account_id = 'IG-DE-OUTRA-ORG'`],
  ["meta_social_platform", `meta_social_platform = 'instagram'`],
  ["datafy_phone_number_id", `datafy_phone_number_id = 'pn-de-outra-org'`],
  ["wacalls_session_id", `wacalls_session_id = 'wc-de-outra-org'`],
  ["uazapi_instance_id", `uazapi_instance_id = 'inst-de-outra-org'`],
];

/**
 * INSERT pela sessão com UMA chave preenchida. O gatilho é BEFORE e roda antes do CHECK de provedor:
 * se ele não recusasse, o erro seria o do CHECK (23514), e a asserção pela mensagem reprovaria.
 */
const insercoes1081: Array<[string, string, string, string]> = [
  ["meta_social_account_id", "meta_social", "meta_social_account_id", "'IG-DE-OUTRA-ORG'"],
  ["meta_social_platform", "meta_social", "meta_social_platform", "'messenger'"],
  ["datafy_phone_number_id", "datafy", "datafy_phone_number_id", "'pn-de-outra-org'"],
  ["wacalls_session_id", "wacalls", "wacalls_session_id", "'wc-de-outra-org'"],
  ["uazapi_instance_id", "uazapi", "uazapi_instance_id", "'inst-de-outra-org'"],
];

const ESTADO_1081 = `select '${MARCA}' || coalesce(meta_social_account_id, 'nulo') || '|' || coalesce(meta_social_platform, 'nulo')
    || '|' || coalesce(datafy_phone_number_id, 'nulo') || '|' || coalesce(wacalls_session_id, 'nulo') || '|' || coalesce(uazapi_instance_id, 'nulo')
  from public.channel_sessions where id = '${LINHA}';`;

describe("1081: o gatilho cobre as demais chaves", () => {
  it("a lista de colunas do gatilho traz as cinco chaves novas depois das quatro da 1080", () => {
    const linhas = servidor(`
      select '${MARCA}' || (pg_get_triggerdef(t.oid) like '%UPDATE OF provider, waha_session_name, webhook_path_token, webhook_secret_encrypted, meta_social_account_id, meta_social_platform, datafy_phone_number_id, wacalls_session_id, uazapi_instance_id%')::text
        from pg_trigger t
       where t.tgrelid = 'public.channel_sessions'::regclass
         and t.tgname = 'trg_channel_sessions_trava_roteamento_do_webhook';
    `);
    expect(linhas).toEqual(["true"]);
  });

  it("a migration 1081 reaplica sem erro e deixa um gatilho só", () => {
    const linhas = servidor(`
      begin;
      ${migration1081}
      ${migration1081}
      select '${MARCA}gatilhos|' || count(*) from pg_trigger
       where tgrelid = 'public.channel_sessions'::regclass and tgname = 'trg_channel_sessions_trava_roteamento_do_webhook';
      select '${MARCA}anon|' || has_function_privilege('anon', 'public.fn_channel_sessions_trava_roteamento_do_webhook()', 'execute')::text;
      rollback;
    `);
    expect(linhas).toEqual(["gatilhos|1", "anon|false"]);
  });
});

describe("1081: o admin da organização NÃO muda as demais chaves de roteamento", () => {
  it.each(chaves1081)("UPDATE de %s é recusado com 42501", (_nome, atribuicao) => {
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

  it("UPDATE que zera wacalls_session_id também é recusado (o desparear grava pelo serviço)", () => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${linhaWaha}
      update public.channel_sessions set wacalls_session_id = 'wc-propria' where id = '${LINHA}';
      ${comoAdmin}
      update public.channel_sessions set wacalls_session_id = null where id = '${LINHA}';
      rollback;
    `);
    expect(erro).toContain(MENSAGEM);
  });

  it.each(insercoes1081)("INSERT com %s pela sessão é recusado", (_nome, provider, colunas, valores) => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${comoAdmin}
      insert into public.channel_sessions (organization_id, provider, ${colunas}, webhook_secret_encrypted)
        values ('${ORG}', '${provider}', ${valores}, '\\x00'::bytea);
      rollback;
    `);
    expect(erro, `o admin inseriu linha com ${colunas}`).not.toBeNull();
    expect(erro).toContain(MENSAGEM);
  });

  it("controle: na MESMA sessão o admin edita outra coluna e reescreve as chaves com o MESMO valor", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${linhaWaha}
      update public.channel_sessions set wacalls_session_id = 'wc-propria', datafy_phone_number_id = 'pn-proprio' where id = '${LINHA}';
      ${comoAdmin}
      with u as (update public.channel_sessions set display_name = 'Renomeada 1081' where id = '${LINHA}' returning 1)
      select '${MARCA}editou|' || count(*) from u;
      with u as (
        update public.channel_sessions
           set meta_social_account_id = meta_social_account_id, meta_social_platform = meta_social_platform,
               datafy_phone_number_id = datafy_phone_number_id, wacalls_session_id = wacalls_session_id,
               uazapi_instance_id = uazapi_instance_id
         where id = '${LINHA}' returning 1)
      select '${MARCA}mesmo_valor|' || count(*) from u;
      reset role;
      ${ESTADO_1081}
      rollback;
    `);
    expect(linhas).toEqual(["editou|1", "mesmo_valor|1", "nulo|nulo|pn-proprio|wc-propria|nulo"]);
  });

  it.each(chaves1081)("anon: UPDATE de %s deixa a linha intacta", (_nome, atribuicao) => {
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
      ${ESTADO_1081}
      rollback;
    `);
    expect(linhas).toEqual(["nulo|nulo|nulo|nulo|nulo"]);
  });
});

describe("1081: o servidor grava as demais chaves", () => {
  it("service_role muda as cinco chaves", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${linhaWaha}
      ${comoServico}
      update public.channel_sessions
         set meta_social_account_id = 'IG-1081', meta_social_platform = 'instagram', datafy_phone_number_id = 'pn-1081',
             wacalls_session_id = 'wc-1081', uazapi_instance_id = 'inst-1081'
       where id = '${LINHA}';
      reset role;
      ${ESTADO_1081}
      rollback;
    `);
    expect(linhas).toEqual(["IG-1081|instagram|pn-1081|wc-1081|inst-1081"]);
  });

  it.each(insercoes1081)("service_role insere linha com %s", (_nome, provider) => {
    // Para o CHECK de provedor passar, cada linha leva a referência completa do provedor.
    const completa: Record<string, [string, string]> = {
      meta_social: ["meta_social_account_id, meta_social_platform", "'IG-1081-i', 'instagram'"],
      datafy: ["datafy_phone_number_id", "'pn-1081-i'"],
      wacalls: ["wacalls_session_id", "'wc-1081-i'"],
      uazapi: ["uazapi_instance_id, uazapi_base_url", "'inst-1081-i', 'https://x.exemplo.com'"],
    };
    const [colunas, valores] = completa[provider]!;
    const linhas = servidor(`
      begin;
      ${fixture}
      ${comoServico}
      with i as (
        insert into public.channel_sessions (organization_id, provider, ${colunas}, webhook_secret_encrypted, archived_at)
          values ('${ORG}', '${provider}', ${valores}, '\\x00'::bytea, now()) returning 1)
      select '${MARCA}inseriu|' || count(*) from i;
      rollback;
    `);
    expect(linhas).toEqual(["inseriu|1"]);
  });
});

/**
 * Migration 1082 (D-249 item 1b): a sessão não DESARQUIVA a conexão. Sem mudar chave nenhuma, pôr
 * `archived_at = null` na linha antiga de uma conta que já foi para outra organização (e lá também foi
 * arquivada) fazia o webhook voltar a achar a linha da organização antiga. Arquivar segue permitido: a
 * exclusão de conexão WAHA arquiva pelo cliente do usuário.
 */
const MENSAGEM_1082 = "a conexão arquivada só pode ser reativada pelo servidor";
const ARQUIVAR_PELO_SERVIDOR = `update public.channel_sessions set archived_at = '2026-01-01T00:00:00Z' where id = '${LINHA}';`;
const ESTADO_1082 = `select '${MARCA}' || coalesce(to_char(archived_at at time zone 'UTC', 'YYYY-MM-DD'), 'nulo') || '|' || coalesce(display_name, 'nulo')
  from public.channel_sessions where id = '${LINHA}';`;

describe("1082: o gatilho cobre archived_at", () => {
  it("a lista de colunas do gatilho termina em archived_at, depois das nove da 1080/1081", () => {
    const linhas = servidor(`
      select '${MARCA}' || (pg_get_triggerdef(t.oid) like '%UPDATE OF provider, waha_session_name, webhook_path_token, webhook_secret_encrypted, meta_social_account_id, meta_social_platform, datafy_phone_number_id, wacalls_session_id, uazapi_instance_id, archived_at ON%')::text
        from pg_trigger t
       where t.tgrelid = 'public.channel_sessions'::regclass
         and t.tgname = 'trg_channel_sessions_trava_roteamento_do_webhook';
    `);
    expect(linhas).toEqual(["true"]);
  });

  it("a migration 1082 reaplica sem erro, deixa um gatilho só e a função fechada", () => {
    const linhas = servidor(`
      begin;
      ${migration1082}
      ${migration1082}
      select '${MARCA}gatilhos|' || count(*) from pg_trigger
       where tgrelid = 'public.channel_sessions'::regclass and tgname = 'trg_channel_sessions_trava_roteamento_do_webhook';
      select '${MARCA}anon|' || has_function_privilege('anon', 'public.fn_channel_sessions_trava_roteamento_do_webhook()', 'execute')::text;
      select '${MARCA}authenticated|' || has_function_privilege('authenticated', 'public.fn_channel_sessions_trava_roteamento_do_webhook()', 'execute')::text;
      select '${MARCA}invoker|' || (not prosecdef)::text from pg_proc where oid = 'public.fn_channel_sessions_trava_roteamento_do_webhook()'::regprocedure;
      rollback;
    `);
    expect(linhas).toEqual(["gatilhos|1", "anon|false", "authenticated|false", "invoker|true"]);
  });
});

describe("1082: o admin da organização NÃO desarquiva", () => {
  it("UPDATE de archived_at para nulo numa linha arquivada é recusado com 42501", () => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${linhaWaha}
      ${ARQUIVAR_PELO_SERVIDOR}
      ${comoAdmin}
      update public.channel_sessions set archived_at = null where id = '${LINHA}';
      rollback;
    `);
    expect(erro, "o admin desarquivou a conexão").not.toBeNull();
    expect(erro).toContain(MENSAGEM_1082);
  });

  it("desarquivar junto com outra coluna também é recusado", () => {
    const erro = erroDe(`
      begin;
      ${fixture}
      ${linhaWaha}
      ${ARQUIVAR_PELO_SERVIDOR}
      ${comoAdmin}
      update public.channel_sessions set archived_at = null, display_name = 'Voltei', status = 'WORKING' where id = '${LINHA}';
      rollback;
    `);
    expect(erro).toContain(MENSAGEM_1082);
  });

  it("controle: na MESMA sessão o admin arquiva e edita a linha arquivada, mas não a desarquiva", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${linhaWaha}
      ${comoAdmin}
      with u as (update public.channel_sessions set archived_at = '2026-02-02T00:00:00Z' where id = '${LINHA}' returning 1)
      select '${MARCA}arquivou|' || count(*) from u;
      with u as (update public.channel_sessions set display_name = 'Arquivada 1082' where id = '${LINHA}' returning 1)
      select '${MARCA}editou|' || count(*) from u;
      with u as (update public.channel_sessions set archived_at = '2026-03-03T00:00:00Z' where id = '${LINHA}' returning 1)
      select '${MARCA}trocou_data|' || count(*) from u;
      do $$
      begin
        begin
          update public.channel_sessions set archived_at = null where id = '${LINHA}';
        exception when insufficient_privilege then
          null;
        end;
      end
      $$;
      reset role;
      ${ESTADO_1082}
      rollback;
    `);
    expect(linhas).toEqual(["arquivou|1", "editou|1", "trocou_data|1", "2026-03-03|Arquivada 1082"]);
  });

  it("controle: numa linha ativa, regravar archived_at = null (nulo para nulo) passa", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${linhaWaha}
      ${comoAdmin}
      with u as (update public.channel_sessions set archived_at = null, display_name = 'Ativa 1082' where id = '${LINHA}' returning 1)
      select '${MARCA}regravou|' || count(*) from u;
      reset role;
      ${ESTADO_1082}
      rollback;
    `);
    expect(linhas).toEqual(["regravou|1", "nulo|Ativa 1082"]);
  });

  it("anon não desarquiva", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${linhaWaha}
      ${ARQUIVAR_PELO_SERVIDOR}
      ${comoAnon}
      do $$
      begin
        begin
          update public.channel_sessions set archived_at = null where id = '${LINHA}';
        exception when insufficient_privilege then
          null;
        end;
      end
      $$;
      reset role;
      ${ESTADO_1082}
      rollback;
    `);
    expect(linhas).toEqual(["2026-01-01|Sonda 1080"]);
  });
});

describe("1082: o servidor desarquiva", () => {
  it("service_role desarquiva", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${linhaWaha}
      ${ARQUIVAR_PELO_SERVIDOR}
      ${comoServico}
      update public.channel_sessions set archived_at = null where id = '${LINHA}';
      reset role;
      ${ESTADO_1082}
      rollback;
    `);
    expect(linhas).toEqual(["nulo|Sonda 1080"]);
  });

  it("a conexão direta (sem SET ROLE) também desarquiva", () => {
    const linhas = servidor(`
      begin;
      ${fixture}
      ${linhaWaha}
      ${ARQUIVAR_PELO_SERVIDOR}
      update public.channel_sessions set archived_at = null where id = '${LINHA}';
      ${ESTADO_1082}
      rollback;
    `);
    expect(linhas).toEqual(["nulo|Sonda 1080"]);
  });
});
