-- manifest: **O que a sessão do navegador ainda alcançava direto no banco, segunda parte.** Central de avisos, retornos agendados e memória do contato (`agent_inbox_items`, `cron_jobs`, `lead_checkpoints`, `lead_notes`, `lead_state`) passam a ser gravados só pelo servidor; `webhook_events_log` fica só do servidor; a sessão deixa de ler `channel_sessions.meta_token_encrypted`, `channel_sessions.meta_webhook_override_uri` e `webhook_sources.secret_encrypted`.
--
-- ⚠️ APLICAR DEPOIS QUE O CÓDIGO NOVO ESTIVER NO AR. O código 2.35.4 ainda usa tudo isto com a sessão de quem
-- está logado: aplicada antes, ele para de listar as conexões e as fontes de captação e de excluir conexão.
-- Pelo mesmo motivo, voltar o código para a 2.35.4 depois desta migration pede desfazer os grants.
-- Idempotente. Espelho no apêndice do baseline, logo depois do bloco da 1313.

do $hb_1314_grants$
declare
  alvo record;
  v_colunas text;
begin
  perform set_config('lock_timeout', '3s', true);

  -- Central, agenda da IA e memória do contato: a sessão lê, o servidor grava.
  revoke insert, update, delete, truncate, references, trigger
    on public.agent_inbox_items, public.cron_jobs, public.lead_checkpoints, public.lead_notes, public.lead_state
    from authenticated, anon;
  -- O arquivo de recebimentos é só do servidor: a rota lê depois de conferir o papel e a fonte.
  revoke all on public.webhook_events_log from public, anon, authenticated;
  grant select, insert, update, delete on public.webhook_events_log to service_role;

  -- Leitura por coluna: a sessão lê tudo menos o segredo. Coluna nova: `grant select (<coluna>)` na migration dela.
  for alvo in
    select * from (values
      ('channel_sessions', '(_encrypted$|^webhook_path_token$|^meta_webhook_override_uri$)'),
      ('webhook_sources', '(_encrypted$|^path_token$)')
    ) as v(tabela, fechadas)
  loop
    select string_agg(format('%I', a.attname), ', ' order by a.attnum)
      into v_colunas
      from pg_attribute a
     where a.attrelid = format('public.%I', alvo.tabela)::regclass
       and a.attnum > 0
       and not a.attisdropped
       and a.attname !~ alvo.fechadas;
    execute format('revoke select on public.%I from authenticated, anon', alvo.tabela);
    execute format('grant select (%s) on public.%I to authenticated', v_colunas, alvo.tabela);
  end loop;
end
$hb_1314_grants$;

do $f$ begin perform public.fn_aplicar_travas_de_suporte(); end $f$;

notify pgrst, 'reload schema';
