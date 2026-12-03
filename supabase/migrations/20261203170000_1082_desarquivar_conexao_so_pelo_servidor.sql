-- manifest: Estende o gatilho da 1080/1081 (`fn_channel_sessions_trava_roteamento_do_webhook`) a `archived_at`: a sessão do PostgREST (`anon`/`authenticated`) não desarquiva mais conexão (data para nulo, 42501), para o admin não reativar a linha antiga de uma conta (Instagram, instância UAZAPI, número Datafy) que já foi para outra organização e voltar a receber as mensagens dela (D-249 item 1b). Arquivar segue permitido. Prova em `tests/invariants/roteamento-do-webhook-so-pelo-servidor.test.ts`.
-- 1082 — Desarquivar a conexão só pelo servidor (D-249 item 1b, fork Hiperbold).
--
-- O defeito. Toda entrada de webhook só acha conexão com `archived_at is null` (WAHA por nome e por
-- token, Meta por token, Instagram/Messenger pela conta em `lib/channels/meta-social/ingest.ts`, voz
-- pela sessão em `lib/wacalls/events-bridge.ts`). O índice único de identificador entre ATIVAS deixa
-- duas organizações terem a mesma conta, desde que só uma esteja ativa. Cenário: a organização A
-- arquivou a conta X; a conta foi conectada em B, que também arquivou; o admin de A punha
-- `archived_at = null` na linha antiga pelo PostgREST (GRANT ALL a `authenticated`, policy
-- `channel_sessions_tenant_update` do admin) e voltava a receber as mensagens da conta X — sem mudar
-- nenhuma chave de roteamento, então a 1081 não via.
--
-- Quem desarquiva legitimamente já é o servidor: `reactivateChannelSession` (oficial, parceiro Graph,
-- Instagram/Messenger), `savePartnerSession`, `salvarConexaoUazapi` recebem o cliente de serviço de
-- todos os chamadores. Nenhum escritor pela sessão desarquiva; nenhum código muda.
--
-- Arquivar (nulo para data) segue permitido à sessão: a exclusão de conexão WAHA em
-- `app/api/v1/channel-sessions/[id]/route.ts` arquiva pelo cliente do usuário (o ramo WAHA não
-- rotaciona o token, então `escritor` é a sessão). Arquivar só tira a linha do roteamento — não dá
-- acesso a nada de outra organização.
--
-- A correção. `create or replace` da MESMA função, com a recusa de data para nulo, e o gatilho
-- recriado com `archived_at` no fim da lista `UPDATE OF`. Mesmo critério: `current_user`, SECURITY
-- INVOKER de propósito — `service_role`, a conexão direta e as funções `security definer` passam.
-- UPDATE que não muda `archived_at`, ou que troca uma data por outra, passa. A coluna nasce no bloco
-- da 0106 do baseline, bem acima deste apêndice. Idempotente: `create or replace` e
-- `drop trigger if exists`.
--
-- No baseline: apêndice idêntico, logo depois do bloco da 1081 e antes da VARREDURA anon.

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
    if new.provider = 'waha'
       or new.waha_session_name is not null
       -- 1081: as demais chaves de roteamento.
       or new.meta_social_account_id is not null
       or new.meta_social_platform is not null
       or new.datafy_phone_number_id is not null
       or new.wacalls_session_id is not null
       or new.uazapi_instance_id is not null then
      raise exception 'o roteamento do webhook da conexão só pode ser gravado pelo servidor' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.provider is distinct from old.provider
     or new.waha_session_name is distinct from old.waha_session_name
     or new.webhook_path_token is distinct from old.webhook_path_token
     or new.webhook_secret_encrypted is distinct from old.webhook_secret_encrypted
     -- 1081: as demais chaves de roteamento.
     or new.meta_social_account_id is distinct from old.meta_social_account_id
     or new.meta_social_platform is distinct from old.meta_social_platform
     or new.datafy_phone_number_id is distinct from old.datafy_phone_number_id
     or new.wacalls_session_id is distinct from old.wacalls_session_id
     or new.uazapi_instance_id is distinct from old.uazapi_instance_id then
    raise exception 'o roteamento do webhook da conexão só pode ser gravado pelo servidor' using errcode = '42501';
  end if;

  -- 1082: desarquivar devolve o roteamento à linha. Arquivar (nulo para data) segue livre.
  if old.archived_at is not null and new.archived_at is null then
    raise exception 'a conexão arquivada só pode ser reativada pelo servidor' using errcode = '42501';
  end if;

  return new;
end;
$$;

comment on function public.fn_channel_sessions_trava_roteamento_do_webhook() is
  '1080 (D-240) + 1081 (D-249) + 1082 (D-249 item 1b): recusa à sessão do PostgREST (current_user anon/authenticated) mudar provider, waha_session_name, webhook_path_token, webhook_secret_encrypted, meta_social_account_id, meta_social_platform, datafy_phone_number_id, wacalls_session_id ou uazapi_instance_id em channel_sessions, inserir linha com provider = waha ou com qualquer uma dessas chaves preenchida, e desarquivar (archived_at de data para nulo). Arquivar segue permitido. SECURITY INVOKER de propósito: service_role, a conexão direta e as funções security definer passam. errcode 42501, mensagens fixas.';

revoke execute on function public.fn_channel_sessions_trava_roteamento_do_webhook() from public, anon, authenticated;

drop trigger if exists trg_channel_sessions_trava_roteamento_do_webhook on public.channel_sessions;
create trigger trg_channel_sessions_trava_roteamento_do_webhook
  before insert or update of provider, waha_session_name, webhook_path_token, webhook_secret_encrypted,
    meta_social_account_id, meta_social_platform, datafy_phone_number_id, wacalls_session_id, uazapi_instance_id,
    archived_at
  on public.channel_sessions
  for each row
  execute function public.fn_channel_sessions_trava_roteamento_do_webhook();
