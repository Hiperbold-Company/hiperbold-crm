-- manifest: Estende o gatilho da 1080 (`fn_channel_sessions_trava_roteamento_do_webhook`) às demais chaves de roteamento de `channel_sessions` — `meta_social_account_id`, `meta_social_platform`, `datafy_phone_number_id`, `wacalls_session_id` e `uazapi_instance_id`: a sessão do PostgREST (`anon`/`authenticated`) não as muda nem insere linha com elas preenchidas (42501), para o admin não apontar a própria linha para a conta, o número ou a sessão de outra organização (D-249 item 1). Prova em `tests/invariants/roteamento-do-webhook-so-pelo-servidor.test.ts`.
-- 1081 — As demais chaves de roteamento da conexão só são gravadas pelo servidor (D-249 item 1, fork Hiperbold).
--
-- O defeito. A 1080 fechou o ataque pelo WAHA: o admin gravava na própria linha o nome de uma sessão
-- do WAHA de outra organização e recebia as mensagens dela. As outras colunas que identificam a conta
-- no provedor seguiam abertas à sessão (GRANT ALL a `authenticated`, policies `channel_sessions_tenant_*`
-- deixam o admin gravar qualquer coluna da própria linha):
--
--   - `meta_social_account_id` + `meta_social_platform`: o webhook ÚNICO do Instagram/Messenger
--     (`/api/v1/webhooks/meta-social`) acha a conexão por (rede, conta), sem token
--     (`lib/channels/meta-social/ingest.ts`). Gravar a conta de outra organização desviava as mensagens;
--   - `wacalls_session_id`: a ponte de eventos de voz (`lib/wacalls/events-bridge.ts`) acha a organização
--     pela sessão do WaCalls, e a ligação de saída usa a sessão gravada (`lib/wacalls/session.ts`):
--     a sessão de outra organização dava as chamadas dela e ligava pelo número dela;
--   - `datafy_phone_number_id` e `uazapi_instance_id`: a entrega chega pela rota por token (já travado
--     na 1080), mas a coluna é o que a entrada confere contra o número/instância do evento e o que o
--     índice único de conexões ativas usa — gravar o identificador de outra organização a impedia de
--     reconectar o próprio número. A `uazapi_instance_id` já era do servidor só na linha criada pelo
--     CRM (0953); a linha comum seguia aberta.
--
-- Já cobertas por outros gatilhos e NÃO repetidas aqui: `zernio_account_id` e `meta_phone_number_id`
-- (com `meta_token_encrypted`/`meta_waba_id`) pela 9093/9104
-- (`fn_channel_sessions_ligacao_ao_provedor_e_do_servidor`); `uazapi_base_url` pela 0914.
--
-- A correção. `create or replace` da MESMA função da 1080, com as colunas novas, e o gatilho recriado
-- com elas na lista `UPDATE OF` (acrescentadas DEPOIS das quatro da 1080). Mesmo critério:
-- `current_user`, SECURITY INVOKER de propósito — `service_role`, a conexão direta e as funções
-- `security definer` (ex. `fn_channel_pareamento_qr_reservar`) passam.
--
--   - UPDATE: recusa mudar qualquer uma. UPDATE que não muda o valor passa.
--   - INSERT: recusa qualquer uma preenchida. Como o CHECK `channel_sessions_provider_ref_check` exige
--     a coluna de referência de cada provedor, a sessão não cria mais conexão nenhuma: todos os
--     escritores legítimos já gravam pelo cliente de serviço, e a rota de pareamento da voz
--     (`/api/v1/voice/sessions/pair`) e o desparear (`lib/voice/desparear.ts`) passaram a gravar por
--     ele, depois de `requireSupportWrite` e `requireRole` (que já cobra o MFA).
--
-- Todas as colunas nascem no bloco da 0131 do baseline (vocabulário do terceiro canal), bem acima deste apêndice, então podem entrar
-- na lista de colunas do gatilho. Idempotente: `create or replace` e `drop trigger if exists`.
--
-- No baseline: apêndice idêntico, logo depois do bloco da 1080 e antes da VARREDURA anon.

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

  return new;
end;
$$;

comment on function public.fn_channel_sessions_trava_roteamento_do_webhook() is
  '1080 (D-240) + 1081 (D-249): recusa à sessão do PostgREST (current_user anon/authenticated) mudar provider, waha_session_name, webhook_path_token, webhook_secret_encrypted, meta_social_account_id, meta_social_platform, datafy_phone_number_id, wacalls_session_id ou uazapi_instance_id em channel_sessions, e inserir linha com provider = waha ou com qualquer uma dessas chaves preenchida. SECURITY INVOKER de propósito: service_role, a conexão direta e as funções security definer passam. errcode 42501, mensagem fixa.';

revoke execute on function public.fn_channel_sessions_trava_roteamento_do_webhook() from public, anon, authenticated;

drop trigger if exists trg_channel_sessions_trava_roteamento_do_webhook on public.channel_sessions;
create trigger trg_channel_sessions_trava_roteamento_do_webhook
  before insert or update of provider, waha_session_name, webhook_path_token, webhook_secret_encrypted,
    meta_social_account_id, meta_social_platform, datafy_phone_number_id, wacalls_session_id, uazapi_instance_id
  on public.channel_sessions
  for each row
  execute function public.fn_channel_sessions_trava_roteamento_do_webhook();
