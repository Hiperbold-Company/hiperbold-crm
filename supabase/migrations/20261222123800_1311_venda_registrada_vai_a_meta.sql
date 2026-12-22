-- manifest: A venda registrada entra na fila de conversões da Meta como compra, uma linha por venda no livro-razão; todo envio leva só o que a Meta ainda não recebeu do negócio, reservado antes de sair (envio_iniciado_em), e a venda excluída antes do envio é cancelada.
--
-- A venda registrada vai à Meta como compra (decisão do dono do produto, 22/12/2026), mesmo com o negócio
-- aberto. Tudo passa pelo caminho que já existe: o evento reservado `ad_conversion.retry_requested`, o
-- consumidor `conversoes.venda` e o livro-razão `ad_conversion_dispatches`, com uma linha por venda
-- (`event_name = 'Venda:<id>'`, único por negócio). Nenhum gatilho faz HTTP.
--
-- Quem já tinha venda, negócio ganho ou envio não é tocado: nada aqui lê nem reenvia linha existente.
-- O evento é da conversão, não do negócio: não acorda automação, aviso, comanda nem webhook de "ganho".
-- Idempotente.

-- ---- a reserva: quando este envio começou a sair ----
-- Preenchida logo antes de o evento sair; apagada quando se sabe que ele não chegou (recusa, teste, limite de
-- chamadas). Enquanto estiver aqui, ou com `status = 'sent'`, o valor conta como recebido pela Meta. Resposta
-- incerta (rede, tempo esgotado, 5xx) mantém a reserva: a repetição leva o mesmo id, valor, moeda e data.
-- A repetição tem prazo: a Meta só reconhece o mesmo id por 48 horas, e depois disso contaria de novo. Passadas
-- 47, a parte é encerrada (`envio_sem_confirmacao`): conta como recebida e não se repete, nem pelo botão.
-- `envio_token` muda a cada tentativa: só quem fez a última pode soltar a reserva.
-- `envio_destino` é o identificador do conjunto de dados, ou do canal, que levou o evento (nunca o token): a Meta
-- só reconhece a repetição no mesmo conjunto. Mudou o destino, a parte também é encerrada em vez de repetir.
alter table public.ad_conversion_dispatches
  add column if not exists envio_iniciado_em timestamptz,
  add column if not exists envio_token uuid,
  add column if not exists envio_destino text;
comment on column public.ad_conversion_dispatches.envio_iniciado_em is
  'Compra da Meta que saiu e ainda não tem resposta certa: conta como recebida (1311). Nulo = nada saiu, ou não chegou.';

drop function if exists public.fn_valor_a_enviar_da_compra(uuid, uuid, uuid);
drop function if exists public.fn_concluir_compra_meta(uuid, uuid, text, text, text, text, boolean, boolean);
drop function if exists public.fn_reservar_compra_meta(uuid, uuid, uuid, boolean, bigint, text);

drop index if exists public.ad_conversion_dispatches_sem_resposta_idx;
create index if not exists ad_conversion_dispatches_sem_resposta_idx
  on public.ad_conversion_dispatches (envio_iniciado_em)
  where envio_iniciado_em is not null and status <> 'sent' and platform = 'meta_ads';

-- O primeiro instante gravado vence (última definição: 0402), menos na compra da Meta sem reserva: ali nada
-- saiu, e a data que vale é a do Ganho de agora.
create or replace function public.fn_preservar_conversao_enviada()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.status = 'sent' and new.status <> 'sent' then return old; end if;
  if not (new.platform = 'meta_ads' and new.event_name ~ '^Purchase(:[0-9]+)?$' and old.envio_iniciado_em is null) then
    new.event_occurred_at := coalesce(old.event_occurred_at, new.event_occurred_at);
  end if;
  new.google_action_id := coalesce(old.google_action_id, new.google_action_id);
  return new;
end;
$$;
revoke execute on function public.fn_preservar_conversao_enviada() from public, anon, authenticated;
grant execute on function public.fn_preservar_conversao_enviada() to service_role;

-- ---- o pedido na fila ----
-- O pedido da venda aponta para a VENDA, não para o negócio: o worker de uma versão anterior a esta procura
-- um negócio com aquele id, não acha e sai sem enviar. Pedido igual ainda não lido não se repete.
create or replace function public.fn_enfileirar_compra_meta(p_org uuid, p_lead uuid, p_evento text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_venda uuid := case when p_evento like 'Venda:%' then substr(p_evento, 7)::uuid end;
begin
  if exists (select 1 from public.event_log e
              where e.organization_id = p_org and e.entity_id = coalesce(v_venda, p_lead)
                and e.event_type = 'ad_conversion.retry_requested' and e.status = 'pending'
                and coalesce(e.payload->>'event_name', 'Purchase') = p_evento) then
    return;
  end if;
  perform public.emit_event('ad_conversion.retry_requested',
    case when v_venda is null then 'crm_lead' else 'crm_lead_venda' end, coalesce(v_venda, p_lead),
    jsonb_build_object('event_name', p_evento, 'lead_id', p_lead), '{}'::jsonb, p_org);
end;
$$;

revoke execute on function public.fn_enfileirar_compra_meta(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.fn_enfileirar_compra_meta(uuid, uuid, text) to service_role;

-- ---- o envio sem resposta que não pode mais se repetir ----
-- Passou do prazo, ou o destino mudou (`p_destino`, quando informado). O valor segue contado, e o que ainda
-- falta do negócio ganho volta à fila. Em negócio aberto não há o que chamar: cada venda registrada tem o
-- próprio pedido e já leva o que passa do contado. `p_atual` é o envio de quem chamou, que segue sozinho.
create or replace function public.fn_encerrar_compra_meta(
  p_org uuid, p_lead uuid, p_destino text default null, p_atual text default null)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ganho boolean;
begin
  select l.status = 'won' into v_ganho from public.crm_leads l
   where l.id = p_lead and l.organization_id = p_org for no key update;
  update public.ad_conversion_dispatches
     set status = 'skipped', reason = 'envio_sem_confirmacao'
   where organization_id = p_org and lead_id = p_lead and platform = 'meta_ads' and status <> 'sent'
     and (envio_iniciado_em <= now() - interval '47 hours'
          or (envio_iniciado_em is not null and p_destino is not null and envio_destino is distinct from p_destino))
     and reason is distinct from 'envio_sem_confirmacao' and reason is distinct from 'venda_excluida_envio_incerto';
  if not found then
    return false;
  end if;
  if v_ganho and p_atual is distinct from 'Purchase' then
    perform public.fn_enfileirar_compra_meta(p_org, p_lead, 'Purchase');
  end if;
  return true;
end;
$$;

revoke execute on function public.fn_encerrar_compra_meta(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.fn_encerrar_compra_meta(uuid, uuid, text, text) to service_role;

-- A varredura do cron: sem ela, a repetição recusada (ou parada sem conexão) nunca seria encerrada, porque
-- ninguém volta a pedir aquele envio. Empresa parada espera: o pedido dela seria descartado pela fila.
create or replace function public.fn_varrer_compras_meta_sem_resposta(p_limite integer default 200)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_negocio record;
  v_total integer := 0;
begin
  for v_negocio in
    select d.organization_id, d.lead_id
      from public.ad_conversion_dispatches d
     where d.platform = 'meta_ads' and d.envio_iniciado_em <= now() - interval '47 hours' and d.status <> 'sent'
       and d.reason is distinct from 'envio_sem_confirmacao' and d.reason is distinct from 'venda_excluida_envio_incerto'
       and public.fn_org_operante(d.organization_id)
     group by d.organization_id, d.lead_id
     order by d.lead_id
     limit p_limite
  loop
    begin
      if public.fn_encerrar_compra_meta(v_negocio.organization_id, v_negocio.lead_id) then
        v_total := v_total + 1;
      end if;
    exception when others then
      raise warning 'o envio sem resposta do negócio % não foi encerrado: %', v_negocio.lead_id, sqlerrm;
    end;
  end loop;
  return v_total;
end;
$$;

revoke execute on function public.fn_varrer_compras_meta_sem_resposta(integer) from public, anon, authenticated;
grant execute on function public.fn_varrer_compras_meta_sem_resposta(integer) to service_role;

-- ---- a venda entra na fila da conversão; excluída, sai dela ----
-- Nada aqui derruba o registro nem a exclusão da venda: a falha vira aviso no log do banco.
create or replace function public.fn_crm_lead_vendas_conversao()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_na_fila boolean := true;
begin
  if tg_op = 'INSERT' then
    begin
      perform public.fn_enfileirar_compra_meta(new.organization_id, new.lead_id, 'Venda:' || new.id);
    exception when others then
      v_na_fila := false;
      raise warning 'a venda % não entrou na fila da Meta: %', new.id, sqlerrm;
    end;
    -- A linha nasce com a venda: fila fora do ar ou empresa parada deixam a pendência à vista, com reenvio.
    -- Só para quem veio de anúncio da Meta, pela mesma regra de `lib/conversoes/leitura-da-atribuicao.ts`.
    begin
      insert into public.ad_conversion_dispatches
        (organization_id, lead_id, platform, event_name, status, reason, event_id, value_cents, currency, event_occurred_at)
      select new.organization_id, new.lead_id, 'meta_ads', 'Venda:' || new.id, 'skipped',
             case when v_na_fila then 'na_fila' else 'fila_indisponivel' end, new.id || ':Purchase',
             new.valor_cents, coalesce(l.currency, 'BRL'), least(new.vendida_em, new.created_at)
        from public.crm_leads l
        join public.contacts c on c.id = l.contact_id and c.organization_id = l.organization_id
       where l.id = new.lead_id and l.organization_id = new.organization_id
         and case
               when c.source_metadata->>'ad_click_source' = 'site' then true
               when btrim(coalesce(c.source_metadata->>'ad_source_id', '')) = '' then
                 c.source_metadata->>'ad_platform' = 'site'
                 and lower(btrim(c.source_metadata->>'utm_source')) in ('meta', 'facebook', 'fb', 'instagram', 'ig')
               else c.source_metadata->>'ad_platform' = 'meta_ads'
             end
      on conflict (organization_id, lead_id, event_name) do nothing;
    exception when others then
      raise warning 'a pendência da venda % não foi gravada: %', new.id, sqlerrm;
    end;
    return null;
  end if;

  begin
    -- Não saiu: cancelada. Saiu, ou pode ter saído: a Meta não aceita estorno por aqui, e o valor segue contado.
    update public.ad_conversion_dispatches d
       set status = case when d.status = 'sent' then d.status else 'skipped' end,
           reason = case when d.status = 'sent' then 'venda_excluida_apos_envio'
                         when d.envio_iniciado_em is not null then 'venda_excluida_envio_incerto'
                         else 'venda_excluida' end
     where d.organization_id = old.organization_id
       and d.lead_id = old.lead_id
       and d.event_name = 'Venda:' || old.id;
    -- Negócio ganho: o Ganho confere de novo o que falta.
    if found and exists (select 1 from public.crm_leads l where l.id = old.lead_id and l.status = 'won') then
      perform public.fn_enfileirar_compra_meta(old.organization_id, old.lead_id, 'Purchase');
    end if;
  exception when others then
    raise warning 'a exclusão da venda % não chegou à fila da Meta: %', old.id, sqlerrm;
  end;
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

-- ---- quanto desta compra a Meta ainda não recebeu, e a reserva dele ----
-- A regra, a mesma para o Ganho (`p_venda` nulo), a venda e o reenvio, sob a trava do negócio:
--   valor = maior entre zero e (valor atual do negócio − o que a Meta já recebeu ou pode ter recebido),
--   só na mesma moeda, e a venda nunca leva mais que o próprio valor.
-- O recebido não olha se a venda ainda existe: a excluída depois do envio continua contada na Meta.
--
-- O Ganho pode sair em mais de uma parte (o valor cresceu, ou uma venda deixou de ir): `Purchase`,
-- `Purchase:2`... cada uma com o próprio id de evento, senão a Meta a descartaria como repetida. Só há uma
-- parte aberta por vez.
--
-- Moeda trocada depois de um envio: valores em moedas diferentes não se somam, e mandar o total de novo contaria
-- em dobro. Nada sai sozinho (`moeda_trocada`). Só vai a venda que é dinheiro novo: registrada depois daquele envio
-- e do Ganho atual, sem venda excluída entre os envios na outra moeda (seria a mesma, registrada de novo).
--
-- `p_reservar` falso só confere (e grava o desfecho de quem não vai). Verdadeiro reserva: chamar logo antes de
-- enviar. `p_valor_conversa` é o valor dito na conversa, e só vale se o negócio continuar sem valor aqui.
create or replace function public.fn_reservar_compra_meta(
  p_org uuid, p_lead uuid, p_venda uuid default null, p_reservar boolean default false,
  p_valor_conversa bigint default null, p_moeda_conversa text default null,
  p_destino text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_lead public.crm_leads%rowtype;
  v_venda public.crm_lead_vendas%rowtype;
  v_linha public.ad_conversion_dispatches%rowtype;
  v_partes bigint := 0;
  v_evento text;
  v_evento_id text;
  v_quando timestamptz;
  v_total bigint;
  v_moeda text;
  v_conversa boolean := false;
  v_recebido bigint;
  v_outra_moeda boolean;
  v_valor bigint;
  v_acao text := 'enviar';
  v_token uuid := gen_random_uuid();
begin
  select * into v_lead from public.crm_leads
   where id = p_lead and organization_id = p_org for no key update;
  if not found then
    return jsonb_build_object('acao', 'lead_inexistente');
  end if;
  v_total := nullif(greatest(v_lead.value_cents, 0), 0);
  v_moeda := upper(coalesce(v_lead.currency, 'BRL'));

  perform public.fn_encerrar_compra_meta(p_org, p_lead, p_destino,
    case when p_venda is null then 'Purchase' else 'Venda:' || p_venda end);

  if p_venda is not null then
    v_evento := 'Venda:' || p_venda;
    v_evento_id := p_venda || ':Purchase';
    select * into v_linha from public.ad_conversion_dispatches
     where organization_id = p_org and lead_id = p_lead and event_name = v_evento;
    if v_linha.status = 'sent' then
      return jsonb_build_object('acao', 'ja_enviada');
    end if;
    select * into v_venda from public.crm_lead_vendas
     where id = p_venda and lead_id = p_lead and organization_id = p_org;
    if v_venda.id is null then
      update public.ad_conversion_dispatches
         set status = 'skipped',
             reason = case when envio_iniciado_em is null then 'venda_excluida' else 'venda_excluida_envio_incerto' end
       where id = v_linha.id;
      return jsonb_build_object('acao', 'venda_excluida');
    end if;
    if v_linha.reason = 'envio_sem_confirmacao' then
      return jsonb_build_object('acao', 'envio_sem_confirmacao');
    end if;
    -- `vendida_em` é o meio-dia do dia da venda: a de hoje, registrada de manhã, cairia no futuro.
    v_quando := least(v_venda.vendida_em, v_venda.created_at);
  else
    select * into v_linha from public.ad_conversion_dispatches
     where organization_id = p_org and lead_id = p_lead and status <> 'sent'
       and reason is distinct from 'envio_sem_confirmacao'
       and (event_name = 'Purchase' or event_name ~ '^Purchase:[0-9]+$')
     order by envio_iniciado_em is null, length(event_name), event_name limit 1;
    if v_linha.id is null then
      select count(*) into v_partes from public.ad_conversion_dispatches
       where organization_id = p_org and lead_id = p_lead
         and (event_name = 'Purchase' or event_name ~ '^Purchase:[0-9]+$');
    end if;
    v_evento := coalesce(v_linha.event_name, case when v_partes = 0 then 'Purchase' else 'Purchase:' || (v_partes + 1) end);
    v_evento_id := p_lead || ':' || v_evento;
    v_quando := v_lead.closed_at;
    -- Reaberto com o envio sem resposta: primeiro se resolve o que saiu.
    if v_lead.status <> 'won' and v_linha.envio_iniciado_em is null then
      return jsonb_build_object('acao', 'nao_e_ganho');
    end if;
    if v_total is null and p_valor_conversa > 0 then
      v_total := p_valor_conversa;
      v_moeda := upper(coalesce(p_moeda_conversa, v_moeda));
      v_conversa := true;
    end if;
  end if;

  -- Saiu e não se sabe se chegou: repete o MESMO evento. Com outro valor, a conta deixaria de fechar.
  if v_linha.envio_iniciado_em is not null then
    if p_reservar then
      update public.ad_conversion_dispatches
         set status = 'skipped', reason = 'nova_tentativa_agendada', attempted_at = clock_timestamp(),
             envio_token = v_token
       where id = v_linha.id;
    end if;
    return jsonb_build_object('acao', 'enviar', 'repetir', true, 'token', v_token, 'evento', v_evento, 'evento_id', v_linha.event_id,
      'valor_cents', v_linha.value_cents, 'moeda', v_linha.currency, 'ocorrido_em', v_linha.event_occurred_at);
  end if;

  if v_total is null then
    return jsonb_build_object('acao', case when v_partes > 0 then 'ja_enviada' else 'sem_valor' end,
      'evento', v_evento, 'evento_id', v_evento_id, 'moeda', v_moeda, 'ocorrido_em', v_quando);
  end if;

  select coalesce(sum(d.value_cents) filter (where upper(coalesce(d.currency, 'BRL')) = v_moeda), 0),
         coalesce(bool_or(upper(coalesce(d.currency, 'BRL')) <> v_moeda
                          and (p_venda is null
                               or v_lead.status <> 'won' or v_lead.closed_at is null or v_lead.closed_at > v_venda.created_at
                               or coalesce(d.envio_iniciado_em, d.attempted_at) >= v_venda.created_at
                               or (d.event_name like 'Venda:%' and not exists (
                                     select 1 from public.crm_lead_vendas v
                                      where v.organization_id = p_org and v.lead_id = p_lead
                                        and v.id = substr(d.event_name, 7)::uuid)))), false)
    into v_recebido, v_outra_moeda
    from public.ad_conversion_dispatches d
   where d.organization_id = p_org and d.lead_id = p_lead and d.platform = 'meta_ads'
     and (d.event_name like 'Venda:%' or d.event_name = 'Purchase' or d.event_name ~ '^Purchase:[0-9]+$')
     and (d.status = 'sent' or d.envio_iniciado_em is not null);
  v_valor := greatest(v_total - v_recebido, 0);

  if p_venda is not null then
    if v_quando < now() - interval '7 days' then
      -- A Meta recusa. Se o negócio é ganho, o Ganho leva o valor dela.
      v_acao := 'venda_antiga';
      if v_lead.status = 'won' then
        perform public.fn_enfileirar_compra_meta(p_org, p_lead, 'Purchase');
      end if;
    elsif v_valor = 0 then
      v_acao := 'ja_contada_no_ganho';
    elsif v_outra_moeda then
      v_acao := 'moeda_trocada';
    end if;
    v_valor := case when v_acao = 'enviar' then least(v_venda.valor_cents, v_valor) else v_venda.valor_cents end;
  elsif v_valor = 0 then
    if v_partes > 0 then
      return jsonb_build_object('acao', 'ja_enviada');
    end if;
    v_acao := 'ja_enviado_nas_vendas';
    v_valor := v_total;
  elsif v_outra_moeda then
    v_acao := 'moeda_trocada';
  end if;

  if p_reservar or v_acao <> 'enviar' then
    insert into public.ad_conversion_dispatches as d
      (organization_id, lead_id, platform, event_name, status, reason, event_id, value_cents, currency,
       event_occurred_at, attempted_at, envio_iniciado_em, envio_token, envio_destino)
    values (p_org, p_lead, 'meta_ads', v_evento, 'skipped',
            case when v_acao = 'enviar' then 'nova_tentativa_agendada' else v_acao end,
            v_evento_id, v_valor, v_moeda, v_quando, clock_timestamp(),
            case when v_acao = 'enviar' then clock_timestamp() end, case when v_acao = 'enviar' then v_token end,
            case when v_acao = 'enviar' then p_destino end)
    on conflict (organization_id, lead_id, event_name) do update
      set platform = excluded.platform, status = excluded.status, reason = excluded.reason, detail = null,
          event_id = excluded.event_id, value_cents = excluded.value_cents, currency = excluded.currency,
          event_occurred_at = excluded.event_occurred_at, attempted_at = excluded.attempted_at,
          envio_iniciado_em = excluded.envio_iniciado_em, envio_token = excluded.envio_token,
          envio_destino = excluded.envio_destino
      where d.status <> 'sent';
  end if;
  return jsonb_build_object('acao', v_acao, 'repetir', false, 'token', v_token, 'evento', v_evento, 'evento_id', v_evento_id,
    'valor_cents', v_valor, 'moeda', v_moeda, 'ocorrido_em', v_quando, 'da_conversa', v_conversa,
    'parcial', v_acao = 'enviar' and p_venda is not null and v_valor < v_venda.valor_cents);
end;
$$;

revoke execute on function public.fn_reservar_compra_meta(uuid, uuid, uuid, boolean, bigint, text, text) from public, anon, authenticated;
grant execute on function public.fn_reservar_compra_meta(uuid, uuid, uuid, boolean, bigint, text, text) to service_role;

-- ---- o desfecho do envio reservado ----
-- `p_soltar`: a Meta com certeza não recebeu. O valor volta a faltar: quem tinha ficado de fora por causa dele
-- volta à fila, e a venda que não foi chama o Ganho. A recusa do próprio Ganho não o chama de novo: seria um laço.
-- `p_token`: o da reserva. O aceite vale de qualquer tentativa (o evento é o mesmo); a falha, só da última. `p_repetido`: a repetição foi aceita com o valor antigo; se o negócio mudou no
-- intervalo, o Ganho confere a diferença.
create or replace function public.fn_concluir_compra_meta(
  p_org uuid, p_lead uuid, p_evento text, p_status text, p_motivo text, p_detalhe text,
  p_soltar boolean, p_repetido boolean, p_token uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ganho boolean;
  v_excluida boolean;
  v_evento text;
begin
  select l.status = 'won' into v_ganho from public.crm_leads l
   where l.id = p_lead and l.organization_id = p_org for no key update;
  v_excluida := p_evento like 'Venda:%' and not exists (
    select 1 from public.crm_lead_vendas v
     where v.organization_id = p_org and v.lead_id = p_lead and v.id = substr(p_evento, 7)::uuid);
  update public.ad_conversion_dispatches d
     set status = case when v_excluida and p_status <> 'sent' then 'skipped' else p_status end,
         reason = case when not v_excluida then p_motivo
                       when p_status = 'sent' then 'venda_excluida_apos_envio'
                       when p_soltar then 'venda_excluida'
                       else 'venda_excluida_envio_incerto' end,
         detail = p_detalhe,
         envio_iniciado_em = case when p_soltar then null else d.envio_iniciado_em end,
         envio_token = case when p_soltar then null else d.envio_token end,
         envio_destino = case when p_soltar then null else d.envio_destino end,
         attempted_at = clock_timestamp()
   where d.organization_id = p_org and d.lead_id = p_lead and d.event_name = p_evento and d.status <> 'sent'
     and (p_status = 'sent' or d.envio_token = p_token);
  if not found then
    return;
  end if;

  if p_soltar then
    for v_evento in
      select d.event_name
        from public.ad_conversion_dispatches d
       where d.organization_id = p_org and d.lead_id = p_lead and d.status <> 'sent' and d.event_name <> p_evento
         and d.event_name like 'Venda:%' and d.reason in ('ja_contada_no_ganho', 'moeda_trocada')
    loop
      perform public.fn_enfileirar_compra_meta(p_org, p_lead, v_evento);
    end loop;
    if v_ganho and p_evento like 'Venda:%' then
      perform public.fn_enfileirar_compra_meta(p_org, p_lead, 'Purchase');
    end if;
  elsif p_repetido and p_status = 'sent' and v_ganho and exists (
    select 1 from public.ad_conversion_dispatches d
     where d.organization_id = p_org and d.lead_id = p_lead and d.platform = 'meta_ads'
       and (d.event_name = 'Purchase' or d.event_name ~ '^Purchase:[0-9]+$')
       and (d.status = 'sent' or d.reason = 'ja_enviado_nas_vendas')) then
    perform public.fn_enfileirar_compra_meta(p_org, p_lead, 'Purchase');
  end if;
end;
$$;

revoke execute on function public.fn_concluir_compra_meta(uuid, uuid, text, text, text, text, boolean, boolean, uuid) from public, anon, authenticated;
grant execute on function public.fn_concluir_compra_meta(uuid, uuid, text, text, text, text, boolean, boolean, uuid) to service_role;

-- ---- o reenvio pela tela alcança a venda e as outras partes do Ganho (última definição: 0803) ----
create or replace function public.fn_solicitar_reenvio_conversao(p_org uuid, p_lead uuid, p_event text)
returns boolean language plpgsql set search_path = public as $$
declare v_linha public.ad_conversion_dispatches%rowtype;
begin
  if p_event is null or not (
    p_event in ('Purchase', 'QualifiedLead', 'LeadSubmitted')
    or p_event ~ '^Purchase:[0-9]{1,4}$'
    or p_event ~ '^Etapa:[0-9a-f-]{36}$'
    or p_event ~ '^MetaEtapa:[0-9a-f-]{36}$'
    or p_event ~ '^Venda:[0-9a-f-]{36}$'
  ) then
    return false;
  end if;
  -- A trava do negócio vem antes da linha, na mesma ordem da reserva.
  perform 1 from public.crm_leads where id = p_lead and organization_id = p_org for no key update;
  select * into v_linha from public.ad_conversion_dispatches
    where organization_id = p_org and lead_id = p_lead and event_name = p_event for update;
  if not found or v_linha.status = 'sent' then return false; end if;
  -- Sem resposta e sem poder repetir: este evento não volta. No negócio ganho, o que falta dele vai à fila.
  if v_linha.reason = 'envio_sem_confirmacao' then return false; end if;
  if v_linha.platform = 'meta_ads' and v_linha.envio_iniciado_em <= now() - interval '47 hours' then
    return public.fn_encerrar_compra_meta(p_org, p_lead)
      and exists (select 1 from public.crm_leads where id = p_lead and organization_id = p_org and status = 'won');
  end if;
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
  elsif p_event !~ '^Purchase' and (v_linha.event_occurred_at is null or v_linha.google_action_id is null) then
    return false;
  end if;
  if p_event ~ '^Purchase' and v_linha.remote_request_id is null and v_linha.envio_iniciado_em is null and not exists (
    select 1 from public.crm_leads where id = p_lead and organization_id = p_org and status = 'won'
  ) then return false; end if;
  if exists (select 1 from public.event_log where organization_id = p_org
    and entity_id = case when p_event ~ '^Venda:' then substr(p_event, 7)::uuid else p_lead end
    and event_type = 'ad_conversion.retry_requested' and status in ('pending', 'processing')
    and coalesce(payload->>'event_name', 'Purchase') = p_event) then return false; end if;
  if p_event ~ '^Venda:' then
    perform public.fn_enfileirar_compra_meta(p_org, p_lead, p_event);
  else
    perform public.emit_event('ad_conversion.retry_requested', 'crm_lead', p_lead,
      jsonb_build_object('event_name', p_event), '{}'::jsonb, p_org);
  end if;
  update public.ad_conversion_dispatches set reason = 'reprocessamento_solicitado', attempted_at = now()
    where id = v_linha.id and organization_id = p_org;
  return true;
end;
$$;

revoke execute on function public.fn_solicitar_reenvio_conversao(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.fn_solicitar_reenvio_conversao(uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';
