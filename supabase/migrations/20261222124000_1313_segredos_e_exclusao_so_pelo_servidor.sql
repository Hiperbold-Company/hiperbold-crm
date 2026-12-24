-- manifest: **O que a sessão do navegador ainda alcançava direto no banco, primeira parte.** Segredos cifrados (`*_encrypted` das conexões, integrações, agenda, banco externo e linha SIP) deixam de ser legíveis pela sessão; `webhook_sources` é lida por gerente ou acima; conversa é apagada só pelo servidor; contato e canal da conversa são da organização da linha; o caminho da foto do contato e o espelho dos modelos da Meta são gravados só pelo servidor; o pacote da LGPD sai só pela rota. A segunda parte é a 1314.
--
-- Adaptação das migrations 9789, 9790 e 9792 do oficial ao nosso esquema.
--
-- PODE SER APLICADA COM O CÓDIGO ANTERIOR (2.35.4) NO AR: nada aqui é usado por ele com a sessão. Ficam de
-- fora, para a 1314, `channel_sessions.meta_token_encrypted`, `channel_sessions.meta_webhook_override_uri`,
-- `webhook_sources.secret_encrypted` e a escrita que o código anterior ainda faz com a sessão.
-- Idempotente, e não reabre o que a 1314 fechou: em `channel_sessions` só fica legível a coluna que já era.
--
-- Cada comando que trava tabela roda num bloco próprio com espera máxima de 3 s, que vale tanto aplicando o
-- arquivo comando a comando quanto numa transação só. Se alguém segurar a tabela, a migration falha e pode ser
-- aplicada de novo inteira.
-- Espelho em dois blocos do apêndice do baseline: as funções antes da VARREDURA anon; os
-- privilégios depois do bloco da 0998, que concede coluna a coluna.

-- 1. O caminho da foto do contato é gravado só pelo servidor (a rota da foto e o cron), sempre em
-- `{organização}/avatars/...`. Mesmo molde de `fn_contacts_carteira_so_pelo_servidor`: o alvo é o papel
-- da sessão; função security definer (fusão, anonimização) e service_role passam.
create or replace function public.fn_contacts_foto_so_pelo_servidor()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user in ('authenticated', 'anon') then
    raise exception 'contacts_foto_so_pelo_servidor' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function public.fn_contacts_foto_so_pelo_servidor() from public, anon, authenticated, service_role;

do $hb_1313_contacts$
begin
  perform set_config('lock_timeout', '3s', true);
  create or replace trigger trg_contacts_foto_so_pelo_servidor
    before update on public.contacts
    for each row
    when (old.avatar_storage_path is distinct from new.avatar_storage_path)
    execute function public.fn_contacts_foto_so_pelo_servidor();

  create or replace trigger trg_contacts_foto_so_pelo_servidor_ao_criar
    before insert on public.contacts
    for each row
    when (new.avatar_storage_path is not null)
    execute function public.fn_contacts_foto_so_pelo_servidor();
end
$hb_1313_contacts$;

-- 2. O contato e o canal da conversa gravada pela sessão são da organização da linha (em `messages` isso já
-- é conferido por `fn_messages_vinculos_da_organizacao`). Security definer: a ficha pode estar fora do
-- alcance de quem só participa da conversa, e a pergunta aqui é só de quem ela é.
create or replace function public.fn_conversations_vinculos_da_sessao()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (
    select 1 from public.contacts ct
     where ct.id = new.contact_id and ct.organization_id = new.organization_id
  ) or not exists (
    select 1 from public.channel_sessions cs
     where cs.id = new.channel_session_id and cs.organization_id = new.organization_id
  ) then
    raise exception 'contato_e_canal_da_organizacao_da_linha' using errcode = '42501';
  end if;
  return null;
end;
$$;
revoke execute on function public.fn_conversations_vinculos_da_sessao() from public, anon, authenticated, service_role;

-- A `when` é avaliada com o papel de quem grava: o caminho do servidor segue sem custo.
do $hb_1313_conversations$
begin
  perform set_config('lock_timeout', '3s', true);
  create or replace trigger trg_conversations_vinculos_da_sessao_ao_criar
    after insert on public.conversations
    for each row
    when (current_user in ('authenticated', 'anon'))
    execute function public.fn_conversations_vinculos_da_sessao();

  create or replace trigger trg_conversations_vinculos_da_sessao
    after update on public.conversations
    for each row
    when (current_user in ('authenticated', 'anon')
      and (old.organization_id, old.contact_id, old.channel_session_id)
        is distinct from (new.organization_id, new.contact_id, new.channel_session_id))
    execute function public.fn_conversations_vinculos_da_sessao();
end
$hb_1313_conversations$;

-- 3. A conversa é apagada só pelo servidor: apagá-la leva as mensagens em cascata, e a sessão já não apaga
-- mensagem (1269). Excluir contato segue pelas funções security definer, com os mesmos papéis.
do $hb_1313_conversations_exclusao$
begin
  perform set_config('lock_timeout', '3s', true);
  drop policy if exists exclusao_so_do_servidor on public.conversations;
  create policy exclusao_so_do_servidor on public.conversations
    as restrictive for delete to authenticated
    using (false);
end
$hb_1313_conversations_exclusao$;

-- 4. As fontes de captação são lidas por gerente ou acima, o piso das rotas e da tela.
do $hb_1313_webhook_sources$
begin
  perform set_config('lock_timeout', '3s', true);
  drop policy if exists "webhook_sources_select" on public.webhook_sources;
  create policy "webhook_sources_select" on public.webhook_sources
    for select using (
      ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
      or public.fn_is_platform_admin()
    );
end
$hb_1313_webhook_sources$;

-- 5. O pacote da LGPD sai só pela rota do pedido, que assina o arquivo com o servidor e registra quem baixou.
do $hb_1313_lgpd_exports$
begin
  perform set_config('lock_timeout', '3s', true);
  drop policy if exists "tenant_read_lgpd_exports" on storage.objects;
end
$hb_1313_lgpd_exports$;

do $hb_1313_grants$
declare
  alvo record;
  v_colunas text;
  v_tabela text;
begin
  perform set_config('lock_timeout', '3s', true);

  -- O espelho dos modelos da Meta é gravado só pela sincronização do servidor.
  revoke insert, update, delete, truncate, references, trigger on public.meta_templates from authenticated, anon;
  -- O arquivo de recebimentos também: aqui sai a escrita que sobrava; a leitura sai na 1314.
  revoke insert, update, delete, truncate, references, trigger on public.webhook_events_log from authenticated, anon;

  -- Tabela que a sessão não grava não tem as três travas do modo de suporte: o mesmo resultado de
  -- `fn_aplicar_travas_de_suporte()`, que recriaria as de todas as tabelas (e travaria as quentes).
  foreach v_tabela in array array['meta_templates', 'webhook_events_log'] loop
    execute format('drop policy if exists support_write_insert on public.%I', v_tabela);
    execute format('drop policy if exists support_write_update on public.%I', v_tabela);
    execute format('drop policy if exists support_write_delete on public.%I', v_tabela);
  end loop;

  -- Leitura por coluna: a sessão lê tudo menos o segredo. Coluna nova: `grant select (<coluna>)` na migration dela.
  for alvo in
    select * from (values
      ('channel_sessions', '(^webhook_path_token$|^(uazapi_token|zernio_token|datafy_token|meta_social_token|webhook_secret)_encrypted$)'),
      ('tenant_integrations', '(_encrypted$|^webhook_path_token$)'),
      ('calendar_connections', '_encrypted$'),
      ('external_db_connections', '^password_'),
      ('voip_trunk_settings', '^password_(encrypted|iv|tag)$')
    ) as v(tabela, fechadas)
  loop
    select string_agg(format('%I', a.attname), ', ' order by a.attnum)
      into v_colunas
      from pg_attribute a
     where a.attrelid = format('public.%I', alvo.tabela)::regclass
       and a.attnum > 0
       and not a.attisdropped
       and a.attname !~ alvo.fechadas
       and (alvo.tabela <> 'channel_sessions' or has_column_privilege('authenticated', a.attrelid, a.attnum, 'select'));
    execute format('revoke select on public.%I from authenticated, anon', alvo.tabela);
    execute format('grant select (%s) on public.%I to authenticated', v_colunas, alvo.tabela);
  end loop;
end
$hb_1313_grants$;

notify pgrst, 'reload schema';
