-- manifest: Gatilho `trg_channel_sessions_trava_roteamento_do_webhook` recusa (42501) à sessão do PostgREST (`anon`/`authenticated`) mudar `provider`, `waha_session_name`, `webhook_path_token` ou `webhook_secret_encrypted` em `channel_sessions`, e inserir linha com `provider = 'waha'` ou `waha_session_name` preenchido: o admin apontava a própria linha para uma sessão do WAHA sem linha e recebia as mensagens dela (D-240). Limpa também o arquivo do webhook WAHA (`webhook_events_log`): tira o token do caminho, troca a assinatura pelo hash sha256 e tira os cabeçalhos de assinatura e chave, para o arquivo não servir de reenvio. Prova em `tests/invariants/roteamento-do-webhook-so-pelo-servidor.test.ts`.
-- 1080 — O roteamento do webhook da conexão só é gravado pelo servidor (D-240, fork Hiperbold).
--
-- O defeito. `channel_sessions` tem GRANT ALL para `authenticated` e as policies
-- `channel_sessions_tenant_insert`/`_update` (0752) deixam o ADMIN da organização gravar qualquer coluna
-- da própria linha pelo PostgREST. Quatro colunas decidem para onde vai o que o WAHA entrega:
--
--   - `waha_session_name`: a rota global e a ingestão acham a conexão pelo nome da sessão. Um admin que
--     grava na própria linha o nome de uma sessão do WAHA sem linha (nome previsível, ex. `default`)
--     passa a receber as mensagens dela;
--   - `webhook_path_token`: a URL por sessão (`/api/v1/webhooks/waha/<token>`);
--   - `webhook_secret_encrypted`: o segredo com que a assinatura é conferida;
--   - `provider`: qual rota aceita o token (a rota por token só aceita `provider = 'waha'`, D-144).
--
-- A correção. Gatilho BEFORE INSERT OR UPDATE OF essas colunas, SECURITY INVOKER de propósito (como
-- `fn_crm_proposals_transicao_da_sessao`): o critério é `current_user`, que é `authenticated`/`anon` só
-- na sessão do PostgREST. O servidor (`service_role`), a conexão direta e as funções `security definer`
-- (ex. `fn_reserve_channel_connection`, chamada pela sessão para reservar a conexão por QR) passam,
-- porque dentro delas `current_user` é o dono. NÃO usa `fn_billing_e_servidor()`: ela lê o GUC `role`,
-- que continua `authenticated` dentro de uma função definer, e recusaria a própria reserva.
--
--   - UPDATE: recusa mudar qualquer uma das quatro. UPDATE que não muda o valor passa.
--   - INSERT: recusa `provider = 'waha'` e `waha_session_name` não nulo. Não recusa `webhook_path_token`
--     (tem DEFAULT, e um BEFORE INSERT não distingue o padrão do valor escolhido) nem
--     `webhook_secret_encrypted` (NOT NULL: a linha de voz `wacalls`, inserida pela sessão em
--     `/api/v1/voice/sessions/pair`, leva o placeholder de um byte). Sem nome de sessão e sem
--     `provider = 'waha'`, a linha não alcança sessão nenhuma do WAHA.
--
-- Por gatilho e não por REVOKE de coluna: o GRANT de tabela já deu o UPDATE, e revogar uma coluna
-- sozinha não tira o que o grant de tabela deu (mesmo motivo da 0914 e da 0953).
--
-- O arquivo do webhook (`webhook_events_log`, legível por gerente+) guardava o corpo, a assinatura
-- (`signature_header` e o cabeçalho `x-webhook-hmac` dentro de `headers`) e o token do caminho: com os
-- três dava para reenviar a entrega. O código passa a gravar só o hash sha256 da assinatura e não grava
-- o token; aqui, as linhas antigas do WAHA recebem a mesma limpeza. O corpo fica (o reprocessamento lê
-- `payload_parsed`, e o corpo não traz segredo). Só `provider = 'waha'`: as outras fontes filtram o
-- arquivo pelo `webhook_path_token` (`lib/operacao/entradas-automaticas.ts`). Idempotente: a segunda
-- passada não encontra linha a mudar.
--
-- No baseline: apêndice idêntico, antes da VARREDURA anon.

create or replace function public.fn_channel_sessions_trava_roteamento_do_webhook()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.provider = 'waha' or new.waha_session_name is not null then
      raise exception 'o roteamento do webhook da conexão só pode ser gravado pelo servidor' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.provider is distinct from old.provider
     or new.waha_session_name is distinct from old.waha_session_name
     or new.webhook_path_token is distinct from old.webhook_path_token
     or new.webhook_secret_encrypted is distinct from old.webhook_secret_encrypted then
    raise exception 'o roteamento do webhook da conexão só pode ser gravado pelo servidor' using errcode = '42501';
  end if;

  return new;
end;
$$;

comment on function public.fn_channel_sessions_trava_roteamento_do_webhook() is
  '1080 (D-240): recusa à sessão do PostgREST (current_user anon/authenticated) mudar provider, waha_session_name, webhook_path_token ou webhook_secret_encrypted em channel_sessions, e inserir linha com provider = waha ou waha_session_name preenchido. SECURITY INVOKER de propósito: service_role, a conexão direta e as funções security definer (fn_reserve_channel_connection) passam. errcode 42501, mensagem fixa.';

revoke execute on function public.fn_channel_sessions_trava_roteamento_do_webhook() from public, anon, authenticated;

drop trigger if exists trg_channel_sessions_trava_roteamento_do_webhook on public.channel_sessions;
create trigger trg_channel_sessions_trava_roteamento_do_webhook
  before insert or update of provider, waha_session_name, webhook_path_token, webhook_secret_encrypted
  on public.channel_sessions
  for each row
  execute function public.fn_channel_sessions_trava_roteamento_do_webhook();

update public.webhook_events_log
   set webhook_path_token = null,
       signature_header = case
         when signature_header is null or signature_header like 'sha256:%' then signature_header
         else 'sha256:' || encode(sha256(convert_to(signature_header, 'UTF8')), 'hex')
       end,
       headers = case when headers is null then null else headers - 'x-webhook-hmac' - 'x-api-key' end
 where provider = 'waha'
   and (
     webhook_path_token is not null
     or (signature_header is not null and signature_header not like 'sha256:%')
     or (headers is not null and (headers ? 'x-webhook-hmac' or headers ? 'x-api-key'))
   );
