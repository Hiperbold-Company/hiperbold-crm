-- manifest: A venda registrada entra na fila de conversões da Meta como compra, uma linha por venda no livro-razão; o Ganho envia só o que as vendas não cobrem, e a venda excluída antes do envio é cancelada.
--
-- A venda registrada vai à Meta como compra (decisão do dono do produto, 22/12/2026), mesmo com o negócio
-- aberto. Tudo passa pelo caminho que já existe: o evento reservado `ad_conversion.retry_requested`, o
-- consumidor `conversoes.venda` e o livro-razão `ad_conversion_dispatches`, com uma linha por venda
-- (`event_name = 'Venda:<id>'`, único por negócio). Nenhum gatilho faz HTTP.
--
-- Quem já tinha venda, negócio ganho ou envio não é tocado: nada aqui lê nem reenvia linha existente.
-- O evento é da conversão, não do negócio: não acorda automação, aviso, comanda nem webhook de "ganho".
-- Idempotente.

-- ---- a venda entra na fila da conversão; excluída, sai dela ----
create or replace function public.fn_crm_lead_vendas_conversao()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    perform public.emit_event('ad_conversion.retry_requested', 'crm_lead', new.lead_id,
      jsonb_build_object('event_name', 'Venda:' || new.id), '{}'::jsonb, new.organization_id);
    return null;
  end if;
  -- Ainda não enviada: cancelada. Já enviada: a Meta não aceita estorno por aqui; fica dito no histórico.
  update public.ad_conversion_dispatches d
     set status = case when d.status = 'sent' then d.status else 'skipped' end,
         reason = case when d.status = 'sent' then 'venda_excluida_apos_envio' else 'venda_excluida' end
   where d.organization_id = old.organization_id
     and d.lead_id = old.lead_id
     and d.event_name = 'Venda:' || old.id;
  return null;
end;
$$;

revoke execute on function public.fn_crm_lead_vendas_conversao() from public, anon, authenticated;

-- O valor do fechamento não é venda nova: é o dinheiro do Ganho, e vai pelo envio do Ganho.
drop trigger if exists trg_crm_lead_vendas_conversao on public.crm_lead_vendas;
create trigger trg_crm_lead_vendas_conversao
  after insert on public.crm_lead_vendas
  for each row when (not new.do_fechamento)
  execute function public.fn_crm_lead_vendas_conversao();
drop trigger if exists trg_crm_lead_vendas_conversao_excluida on public.crm_lead_vendas;
create trigger trg_crm_lead_vendas_conversao_excluida
  after delete on public.crm_lead_vendas
  for each row when (not old.do_fechamento)
  execute function public.fn_crm_lead_vendas_conversao();

-- ---- quanto desta compra a Meta ainda não recebeu ----
-- Com `p_venda` nulo, é o Ganho: o valor do negócio menos as vendas registradas (cada uma tem o próprio
-- envio) e menos as já enviadas que foram excluídas. Zero sem `coberto_por_vendas` = negócio sem valor.
-- A venda que passou de 7 dias sem sair não sai mais sozinha (a Meta recusa): o Ganho leva o valor dela.
-- Com `p_venda`, é a venda: o valor dela, menos o que um Ganho JÁ ENVIADO cobriu e o negócio não guarda
-- como valor do fechamento (negócio ganho, enviado, reaberto e vendido de novo).
--
-- O lock do negócio é o mesmo do registro da venda: os dois envios nunca calculam sobre o mesmo retrato.
-- O Ganho deixa a reserva no livro-razão antes de sair; a venda que a encontra fresca espera (`aguardar`).
create or replace function public.fn_valor_a_enviar_da_compra(p_org uuid, p_lead uuid, p_venda uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_lead public.crm_leads%rowtype;
  v_ganho public.ad_conversion_dispatches%rowtype;
  v_vendas bigint;
  -- Vendas que não têm mais envio próprio.
  v_velhas uuid[];
  v_excluidas bigint;
  v_antes bigint;
  v_valor bigint;
  v_criada timestamptz;
  v_coberto bigint := 0;
begin
  select * into v_lead from public.crm_leads
   where id = p_lead and organization_id = p_org for no key update;
  if not found then
    return jsonb_build_object('valor_cents', null, 'aguardar', false);
  end if;
  select * into v_ganho from public.ad_conversion_dispatches
   where organization_id = p_org and lead_id = p_lead and event_name = 'Purchase' and platform = 'meta_ads';

  select coalesce(array_agg(v.id), '{}'::uuid[]) into v_velhas
    from public.crm_lead_vendas v
   where v.lead_id = p_lead and not v.do_fechamento
     and least(v.vendida_em, v.created_at) < now() - interval '7 days'
     and not exists (select 1 from public.ad_conversion_dispatches d
                      where d.organization_id = p_org and d.lead_id = p_lead
                        and d.event_name = 'Venda:' || v.id and d.status = 'sent');

  if p_venda is null then
    select coalesce(sum(v.valor_cents), 0) into v_vendas
      from public.crm_lead_vendas v
     where v.lead_id = p_lead and not v.do_fechamento and v.id <> all (v_velhas);
    select coalesce(sum(d.value_cents), 0) into v_excluidas
      from public.ad_conversion_dispatches d
     where d.organization_id = p_org and d.lead_id = p_lead and d.status = 'sent'
       and d.event_name like 'Venda:%' and d.reason = 'venda_excluida_apos_envio';
    v_valor := greatest(v_lead.value_cents - v_vendas - v_excluidas, 0);
    -- Reserva: só o que vai sair, e nunca por cima do que já saiu.
    if v_lead.status = 'won' and v_valor > 0 then
      insert into public.ad_conversion_dispatches
        (organization_id, lead_id, platform, event_name, status, reason, event_id, value_cents, currency, attempted_at)
      values (p_org, p_lead, 'meta_ads', 'Purchase', 'skipped', 'nova_tentativa_agendada',
              p_lead::text || ':Purchase', v_valor, v_lead.currency, clock_timestamp())
      on conflict (organization_id, lead_id, event_name) do update
        set status = 'skipped', reason = 'nova_tentativa_agendada', platform = 'meta_ads',
            value_cents = excluded.value_cents, currency = excluded.currency, attempted_at = excluded.attempted_at
        where ad_conversion_dispatches.status <> 'sent';
    end if;
    return jsonb_build_object('valor_cents', v_valor, 'aguardar', false,
      'coberto_por_vendas', coalesce(v_lead.value_cents, 0) > 0 and v_valor = 0);
  end if;

  select v.valor_cents, v.created_at into v_valor, v_criada
    from public.crm_lead_vendas v
   where v.id = p_venda and v.lead_id = p_lead and v.organization_id = p_org;
  if v_valor is null then
    return jsonb_build_object('valor_cents', null, 'aguardar', false);
  end if;
  if v_ganho.id is not null
     and not exists (select 1 from public.crm_lead_vendas v where v.lead_id = p_lead and v.do_fechamento) then
    if v_ganho.status = 'sent' then
      -- O que o Ganho enviou paga primeiro as que ele levou no lugar delas.
      select greatest(coalesce(v_ganho.value_cents, 0) - coalesce(sum(v.valor_cents), 0), 0) into v_coberto
        from public.crm_lead_vendas v where v.id = any (v_velhas);
    elsif v_ganho.reason = 'nova_tentativa_agendada' and v_ganho.attempted_at > clock_timestamp() - interval '2 minutes' then
      return jsonb_build_object('valor_cents', v_valor, 'aguardar', true);
    end if;
  end if;
  -- As vendas gastam o que o Ganho cobriu na ordem em que foram registradas.
  select coalesce(sum(v.valor_cents), 0) into v_antes
    from public.crm_lead_vendas v
   where v.lead_id = p_lead and not v.do_fechamento and v.id <> all (v_velhas)
     and (v.created_at, v.id) < (v_criada, p_venda);
  return jsonb_build_object('aguardar', false,
    'valor_cents', greatest(v_antes + v_valor - v_coberto, 0) - greatest(v_antes - v_coberto, 0));
end;
$$;

revoke execute on function public.fn_valor_a_enviar_da_compra(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_valor_a_enviar_da_compra(uuid, uuid, uuid) to service_role;

-- ---- o reenvio pela tela alcança a venda (última definição: 0803) ----
create or replace function public.fn_solicitar_reenvio_conversao(p_org uuid, p_lead uuid, p_event text)
returns boolean language plpgsql set search_path = public as $$
declare v_linha public.ad_conversion_dispatches%rowtype;
begin
  if p_event is null or not (
    p_event in ('Purchase', 'QualifiedLead', 'LeadSubmitted')
    or p_event ~ '^Etapa:[0-9a-f-]{36}$'
    or p_event ~ '^MetaEtapa:[0-9a-f-]{36}$'
    or p_event ~ '^Venda:[0-9a-f-]{36}$'
  ) then
    return false;
  end if;
  select * into v_linha from public.ad_conversion_dispatches
    where organization_id = p_org and lead_id = p_lead and event_name = p_event for update;
  if not found or v_linha.status = 'sent' then return false; end if;
  if p_event = 'LeadSubmitted' then
    if v_linha.platform <> 'meta_ads' or v_linha.event_occurred_at is null
       or v_linha.event_id is distinct from p_lead::text || ':LeadSubmitted'
       or v_linha.meta_event_name is distinct from 'LeadSubmitted'
       or (v_linha.claim_token is not null and v_linha.claimed_until > now())
       then return false; end if;
  elsif p_event ~ '^MetaEtapa:' then
    if v_linha.event_occurred_at is null or v_linha.meta_event_name is null then return false; end if;
  elsif p_event ~ '^Venda:' then
    -- Venda excluída não volta a ser enviada.
    if not exists (select 1 from public.crm_lead_vendas v
                    where v.organization_id = p_org and v.lead_id = p_lead
                      and v.id = substr(p_event, 7)::uuid) then return false; end if;
  elsif p_event <> 'Purchase' and (v_linha.event_occurred_at is null or v_linha.google_action_id is null) then
    return false;
  end if;
  if p_event = 'Purchase' and v_linha.remote_request_id is null and not exists (
    select 1 from public.crm_leads where id = p_lead and organization_id = p_org and status = 'won'
  ) then return false; end if;
  if exists (select 1 from public.event_log where organization_id = p_org and entity_id = p_lead
    and event_type = 'ad_conversion.retry_requested' and status in ('pending', 'processing')
    and coalesce(payload->>'event_name', 'Purchase') = p_event) then return false; end if;
  perform public.emit_event('ad_conversion.retry_requested', 'crm_lead', p_lead,
    jsonb_build_object('event_name', p_event), '{}'::jsonb, p_org);
  update public.ad_conversion_dispatches set reason = 'reprocessamento_solicitado', attempted_at = now()
    where id = v_linha.id and organization_id = p_org;
  return true;
end;
$$;

revoke execute on function public.fn_solicitar_reenvio_conversao(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.fn_solicitar_reenvio_conversao(uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';
