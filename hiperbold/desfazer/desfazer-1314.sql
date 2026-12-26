\set ON_ERROR_STOP on
-- SÓ PARA EMERGÊNCIA. Desfaz a migration 1314. Nunca executado: testar numa cópia antes.
--
-- Quando usar: o código precisou voltar para a 2.35.4 (que usa estas tabelas com a sessão de quem está logado)
-- e a 1314 já estava aplicada. Reabre à sessão o que a 1314 fechou; não mexe em dado nenhum.
-- Ordem: este arquivo vem ANTES do desfazer-1313.sql. Não toca no histórico de migrations: para fechar de novo,
-- aplique outra vez o arquivo da 1314, que é idempotente.
-- Trava por instantes só as oito tabelas do laço, com espera máxima de 3 s. `anon` não recebe nada de volta.
do $desfaz_1314$
declare
  v_tabela text;
begin
  perform set_config('lock_timeout', '3s', true);

  -- As travas do modo de suporte voltam junto com a escrita: sem elas, o suporte só de leitura gravaria.
  foreach v_tabela in array array['agent_inbox_items', 'cron_jobs', 'lead_checkpoints', 'lead_notes', 'lead_state', 'external_db_connections', 'tenant_integrations', 'voip_trunk_settings'] loop
    execute format('drop policy if exists support_write_insert on public.%I', v_tabela);
    execute format('create policy support_write_insert on public.%I as restrictive for insert to authenticated with check (public.fn_support_write_allowed(organization_id))', v_tabela);
    execute format('drop policy if exists support_write_update on public.%I', v_tabela);
    execute format('create policy support_write_update on public.%I as restrictive for update to authenticated using (public.fn_support_write_allowed(organization_id)) with check (public.fn_support_write_allowed(organization_id))', v_tabela);
    execute format('drop policy if exists support_write_delete on public.%I', v_tabela);
    execute format('create policy support_write_delete on public.%I as restrictive for delete to authenticated using (public.fn_support_write_allowed(organization_id))', v_tabela);
    execute format('grant insert, update, delete on public.%I to authenticated', v_tabela);
  end loop;

  grant select on public.webhook_events_log to authenticated;
  grant select (meta_token_encrypted, meta_webhook_override_uri) on public.channel_sessions to authenticated;
  grant select (secret_encrypted) on public.webhook_sources to authenticated;
end
$desfaz_1314$;

notify pgrst, 'reload schema';
