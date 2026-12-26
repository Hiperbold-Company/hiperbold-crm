\set ON_ERROR_STOP on
-- SÓ PARA EMERGÊNCIA. Desfaz a migration 1313. Nunca executado: testar numa cópia antes.
--
-- A 1313 não é usada pelo código anterior com a sessão, então voltar a versão do código NÃO pede este arquivo.
-- Serve se a própria 1313 causar problema (por exemplo, recusar gravação legítima em conversas ou contatos).
-- Reabre à sessão segredos cifrados, exclusão de conversa e o pacote da LGPD; não mexe em dado nenhum.
-- Ordem: rode ANTES o desfazer-1314.sql (este arquivo confere e para se a 1314 ainda valer).
-- Cada bloco espera no máximo 3 s por tabela ocupada; se falhar, rode o arquivo de novo (é seguro repetir).
do $confere$
begin
  if not has_table_privilege('authenticated', 'public.agent_inbox_items', 'insert') then
    raise exception 'A 1314 ainda está aplicada: rode antes o desfazer-1314.sql';
  end if;
end
$confere$;

do $desfaz_1313_contacts$
begin
  perform set_config('lock_timeout', '3s', true);
  drop trigger if exists trg_contacts_foto_so_pelo_servidor on public.contacts;
  drop trigger if exists trg_contacts_foto_so_pelo_servidor_ao_criar on public.contacts;
end
$desfaz_1313_contacts$;
drop function if exists public.fn_contacts_foto_so_pelo_servidor();

do $desfaz_1313_conversations$
begin
  perform set_config('lock_timeout', '3s', true);
  drop trigger if exists trg_conversations_vinculos_da_sessao_ao_criar on public.conversations;
  drop trigger if exists trg_conversations_vinculos_da_sessao on public.conversations;
  drop policy if exists exclusao_so_do_servidor on public.conversations;
end
$desfaz_1313_conversations$;
drop function if exists public.fn_conversations_vinculos_da_sessao();

do $desfaz_1313_webhook_sources$
begin
  perform set_config('lock_timeout', '3s', true);
  drop policy if exists "webhook_sources_select" on public.webhook_sources;
  create policy "webhook_sources_select" on public.webhook_sources
    for select using (
      (organization_id in (select public.fn_user_org_ids()))
      or public.fn_is_platform_admin()
    );
end
$desfaz_1313_webhook_sources$;

do $desfaz_1313_lgpd_exports$
begin
  perform set_config('lock_timeout', '3s', true);
  drop policy if exists "tenant_read_lgpd_exports" on storage.objects;
  create policy "tenant_read_lgpd_exports" on storage.objects for select
    using (
      bucket_id = 'lgpd-exports'
      and public.fn_role_at_least((split_part(name, '/', 1))::uuid, 'admin')
    );
end
$desfaz_1313_lgpd_exports$;

do $desfaz_1313_grants$
declare
  v_tabela text;
  v_colunas text;
begin
  perform set_config('lock_timeout', '3s', true);

  -- `webhook_events_log` não volta: ali a 1313 só tirou TRUNCATE, REFERENCES e TRIGGER, que nenhuma tela usa.
  foreach v_tabela in array array['meta_templates'] loop
    execute format('drop policy if exists support_write_insert on public.%I', v_tabela);
    execute format('create policy support_write_insert on public.%I as restrictive for insert to authenticated with check (public.fn_support_write_allowed(organization_id))', v_tabela);
    execute format('drop policy if exists support_write_update on public.%I', v_tabela);
    execute format('create policy support_write_update on public.%I as restrictive for update to authenticated using (public.fn_support_write_allowed(organization_id)) with check (public.fn_support_write_allowed(organization_id))', v_tabela);
    execute format('drop policy if exists support_write_delete on public.%I', v_tabela);
    execute format('create policy support_write_delete on public.%I as restrictive for delete to authenticated using (public.fn_support_write_allowed(organization_id))', v_tabela);
    execute format('grant insert, update, delete on public.%I to authenticated', v_tabela);
  end loop;

  -- Leitura da tabela inteira, como era; nas duas primeiras, tudo menos o endereço do webhook (0948).
  grant select on public.calendar_connections, public.external_db_connections, public.voip_trunk_settings to authenticated;
  foreach v_tabela in array array['channel_sessions', 'tenant_integrations'] loop
    select string_agg(format('%I', a.attname), ', ' order by a.attnum)
      into v_colunas
      from pg_attribute a
     where a.attrelid = format('public.%I', v_tabela)::regclass
       and a.attnum > 0
       and not a.attisdropped
       and a.attname <> 'webhook_path_token';
    execute format('grant select (%s) on public.%I to authenticated', v_colunas, v_tabela);
  end loop;
end
$desfaz_1313_grants$;

notify pgrst, 'reload schema';
