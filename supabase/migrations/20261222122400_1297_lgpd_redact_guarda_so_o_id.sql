-- 1297 — O PEDIDO DE EXCLUSÃO GUARDAVA O CONTATO DE QUEM PEDIU PARA SER APAGADO
-- manifest: **Pedido de LGPD guarda só a prova, e o arquivo dos canais esquece o titular.** Todo pedido `redact` guarda do cliente só o id na loja; todo pedido concluído perde e-mail, telefone e endereço de entrega de `lgpd_requests.request_payload` (gatilho, e os antigos agora). Anonimizar um contato passa a tirar dele as linhas de `webhook_events_log` dos canais de conversa (WhatsApp e redes sociais), por telefone, LID ou id social, e fecha a entrega dele que ainda seria reprocessada. Idempotente.

update public.lgpd_requests
   set request_payload = jsonb_set(
         request_payload,
         '{customer}',
         case when request_payload->'customer' ? 'id'
              then jsonb_build_object('id', request_payload->'customer'->'id')
              else 'null'::jsonb end)
 where request_type = 'redact'
   -- CASE, não AND: o SQL não garante a ordem, e `- 'id'` num `customer` nulo é erro.
   and case when jsonb_typeof(request_payload->'customer') = 'object'
            then (request_payload->'customer') - 'id' <> '{}'::jsonb
            else false end;

-- ── O PEDIDO CONCLUÍDO GUARDA SÓ A PROVA ───────────────────────────────────
--
-- Depois de concluído, ninguém mais lê o e-mail e o telefone que vieram no pedido: o
-- envio já foi feito. O que prova o pedido continua: quem pediu (id na loja e
-- `contact_id`), tipo, origem, datas, resultado, o hash do destino em
-- `result.delivered_to_hash` e a trilha de auditoria. Pedido aberto, em revisão ou
-- recusado NÃO muda: o endereço ainda serve para responder a pessoa.
create or replace function public.fn_lgpd_pedido_so_com_a_prova(p jsonb)
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $$
  select case when jsonb_typeof(p) is distinct from 'object' then p else
    (p - array['email', 'phone', 'customer', 'delivery'])
    || case when p ? 'customer' then jsonb_build_object('customer',
         case when jsonb_typeof(p->'customer') = 'object' and p->'customer' ? 'id'
              then jsonb_build_object('id', p->'customer'->'id') else 'null'::jsonb end)
       else '{}'::jsonb end
    || case when p ? 'delivery' then jsonb_build_object('delivery',
         case when jsonb_typeof(p->'delivery') = 'object' and p->'delivery' ? 'method'
              then jsonb_build_object('method', p->'delivery'->'method') else 'null'::jsonb end)
       else '{}'::jsonb end
  end;
$$;
revoke execute on function public.fn_lgpd_pedido_so_com_a_prova(jsonb) from public, anon, authenticated;
grant execute on function public.fn_lgpd_pedido_so_com_a_prova(jsonb) to service_role;

create or replace function public.fn_lgpd_pedido_concluido()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  new.request_payload := public.fn_lgpd_pedido_so_com_a_prova(new.request_payload);
  return new;
end;
$$;
revoke execute on function public.fn_lgpd_pedido_concluido() from public, anon, authenticated;

create or replace trigger trg_lgpd_pedido_concluido
  before insert or update on public.lgpd_requests
  for each row when (new.status = 'completed')
  execute function public.fn_lgpd_pedido_concluido();

update public.lgpd_requests
   set request_payload = public.fn_lgpd_pedido_so_com_a_prova(request_payload)
 where status = 'completed'
   and public.fn_lgpd_pedido_so_com_a_prova(request_payload) is distinct from request_payload;

-- ── O ARQUIVO DOS AVISOS DOS CANAIS ────────────────────────────────────────
--
-- `webhook_events_log` guarda o corpo de cada mensagem até a retenção (7 dias), e
-- `external_id` guarda o telefone até a linha ser apagada (90 dias).
-- `fn_limpar_rastro_do_titular` só alcança a Nuvemshop. Esta é a irmã dos canais de
-- conversa, por organização e pela identidade do titular (telefone e variantes, LID,
-- id na rede social).
--
-- A entrega ainda por reprocessar (`received`, ou `error` com `transitoria:`) que era só
-- do titular é FECHADA: sem corpo, o reprocessamento a daria por perdida e abriria aviso
-- na Central. A barreira de `lib/channels/titular-na-retomada.ts` continua valendo para o
-- que chegar depois; ela não conhece o id da rede social, e este passo cobre esse caso.
--
-- Entrega com mensagens de várias pessoas (o canal oficial agrupa) ou de outra pessoa que
-- cita o titular: sai só a parte dele, e o resto segue para ser reprocessado.
--
-- Quem já estava anonimizado não é alcançado (o telefone não existe mais para procurar): o
-- corpo dessas linhas sai pela retenção.

-- Devolve o corpo sem o titular. NULL = o objeto é dele, e sai inteiro.
--
-- De quem é a mensagem só decide a chave que os canais usam para remetente ou conversa
-- (`v_dono`), e só dentro dos objetos do próprio envelope (`v_envelope`). Citação, menção,
-- reação e formato que ninguém catalogou perdem a parte dele, nunca a mensagem: tratar a
-- mensagem de outra pessoa como dele a fecharia sem entrar no CRM, e isso não volta. O
-- texto dele que sobrar num formato desconhecido sai pela retenção.
create or replace function public.fn_entrega_sem_titular(p jsonb, p_ids text[], p_chave text default null)
returns jsonb
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_dono constant text[] := array[
    'id', 'from', 'to', 'author', 'participant', 'participantalt', 'participantpn', 'participantid',
    'remotejid', 'remotejidalt', 'chatid', 'chatlid', 'wa_chatid', 'wa_chatlid',
    'sender', 'senderalt', 'sender_pn', 'sender_lid', 'senderpn', 'senderlid', 'recipient',
    'phone', 'phonenumber', 'businessscopeduserid', 'wa_id', 'recipient_id', 'user_id', 'from_user_id'];
  v_envelope constant text[] := array[
    'payload', '_data', 'data', 'info', 'key', 'message', 'chat', 'conversation', 'contact',
    'sender', 'recipient', 'participant'];
  v_citacao constant text[] := array[
    'quotedmsg', 'quotedmessage', 'quoted', 'replyto', 'reply_to', 'contextinfo', 'context'];
  v_texto text;
  v_item record;
  v_parte jsonb;
  v_saida jsonb;
  v_id text;
begin
  case jsonb_typeof(p)
    when 'object' then
      v_saida := '{}'::jsonb;
      for v_item in select key, value from jsonb_each(p) loop
        -- Mapa cuja chave é o próprio id dele.
        continue when public.fn_entrega_sem_titular(to_jsonb(v_item.key), p_ids) is null;
        v_parte := public.fn_entrega_sem_titular(v_item.value, p_ids, v_item.key);
        if lower(v_item.key) = any (v_citacao) then
          -- Citar uma mensagem dele: sai a citação inteira, com o texto citado.
          continue when v_parte is distinct from v_item.value;
        elsif v_parte is null then
          if jsonb_typeof(v_item.value) <> 'object' or lower(v_item.key) = any (v_envelope) then
            return null;
          end if;
          continue;
        end if;
        v_saida := v_saida || jsonb_build_object(v_item.key, v_parte);
      end loop;
      return v_saida;
    when 'array' then
      return coalesce((
        select jsonb_agg(x.parte order by x.ordinality)
          from (select public.fn_entrega_sem_titular(e.value, p_ids) as parte, e.ordinality
                  from jsonb_array_elements(p) with ordinality e) x
         where x.parte is not null), '[]'::jsonb);
    when 'string', 'number' then
      v_texto := p #>> '{}';
      -- "+55 11 9…", "5511…@c.us", "5511…:12@s.whatsapp.net", "…@lid" e o id puro.
      if (p_chave is null or lower(p_chave) = any (v_dono))
         and regexp_replace(regexp_replace(v_texto, '[@:].*$', ''), '[^[:alnum:]]', '', 'g')
             in (select regexp_replace(i, '[^[:alnum:]]', '', 'g') from unnest(p_ids) i) then
        return null;
      end if;
      if v_texto like '%BEGIN:VCARD%' and exists (select 1 from unnest(p_ids) i where position(i in v_texto) > 0) then
        return to_jsonb('[redigido]'::text);
      end if;
      foreach v_id in array p_ids loop
        if position(v_id in v_texto) > 0 then
          v_texto := regexp_replace(v_texto,
            '(?<![0-9])' || regexp_replace(v_id, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') || '(?![0-9])', '[redigido]', 'g');
        end if;
      end loop;
      return case when v_texto is distinct from (p #>> '{}') then to_jsonb(v_texto) else p end;
    else
      return p;
  end case;
end;
$$;
revoke execute on function public.fn_entrega_sem_titular(jsonb, text[], text) from public, anon, authenticated;
grant execute on function public.fn_entrega_sem_titular(jsonb, text[], text) to service_role;

create or replace function public.fn_limpar_rastro_nos_canais(p_org uuid, p_ids text[])
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ids text[];
  v_parecidos text[];
  v_padrao text;
  v_linha record;
  v_novo jsonb;
  v_pendente boolean;
  v_n int := 0;
begin
  -- Id curto casaria com qualquer coisa.
  select coalesce(array_agg(distinct i), '{}'),
         array_agg(distinct '%' || replace(replace(replace(i, '\', '\\'), '%', '\%'), '_', '\_') || '%'),
         '(?<![0-9])(' || string_agg(distinct regexp_replace(i, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g'), '|') || ')(?![0-9])'
    into v_ids, v_parecidos, v_padrao
    from unnest(coalesce(p_ids, '{}')) i
   where length(i) >= 8;
  if cardinality(v_ids) = 0 then
    return 0;
  end if;

  for v_linha in
    select w.id, w.payload_parsed, w.raw_body, w.external_id, w.status, w.error_message
      from public.webhook_events_log w
     where w.organization_id = p_org
       and w.provider in ('waha', 'uazapi', 'meta_cloud', 'zernio', 'datafy')
       and (w.raw_body like any (v_parecidos) or w.external_id like any (v_parecidos))
  loop
    v_novo := public.fn_entrega_sem_titular(v_linha.payload_parsed, v_ids);
    -- Só o número PARECIDO com o de outra pessoa (pedaço de um número maior).
    continue when v_novo is not distinct from v_linha.payload_parsed
      and coalesce(v_linha.raw_body, '') !~ v_padrao
      and coalesce(v_linha.external_id, '') !~ v_padrao;

    v_pendente := v_novo is null and v_linha.payload_parsed is not null
      and (v_linha.status = 'received'
           or (v_linha.status = 'error' and coalesce(v_linha.error_message, '') like 'transitoria:%'));

    update public.webhook_events_log w set
      raw_body = case when w.raw_body is null then null else '[redigido]' end,
      payload_parsed = v_novo,
      external_id = case when w.external_id ~ v_padrao then null else w.external_id end,
      status = case when v_pendente then 'processed' else w.status end,
      processed_at = case when v_pendente then now() else w.processed_at end,
      error_message = case
        when v_pendente then 'lgpd: titular apagado a pedido'
        when w.error_message ~ v_padrao then regexp_replace(w.error_message, v_padrao, '[redigido]', 'g')
        else w.error_message end
    where w.id = v_linha.id and w.organization_id = p_org;
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke execute on function public.fn_limpar_rastro_nos_canais(uuid, text[]) from public, anon, authenticated;
grant execute on function public.fn_limpar_rastro_nos_canais(uuid, text[]) to service_role;

-- Gatilho próprio, na virada de `is_anonymized`: a identidade só existe no OLD da ficha e
-- em `contact_phones`, que a cascata apaga logo depois.
create or replace function public.fn_contato_esquecido_limpa_canais()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ids text[];
begin
  select array_agg(distinct i) into v_ids
    from (
      select unnest(public.fn_telefone_variantes(old.phone_number)) as i
      union all
      select regexp_replace(old.wa_lid, '@.*$', '')
      union all
      -- `<rede>:<conta>:<cliente>`: o corpo traz só o id do cliente.
      select regexp_replace(old.social_identity, '^.*:', '')
      union all
      select unnest(public.fn_telefone_variantes(t.phone_number))
        from public.contact_phones t where t.organization_id = new.organization_id and t.contact_id = new.id
      union all
      select regexp_replace(t.wa_lid, '@.*$', '')
        from public.contact_phones t where t.organization_id = new.organization_id and t.contact_id = new.id
    ) x
   where i is not null and i <> '';
  perform public.fn_limpar_rastro_nos_canais(new.organization_id, v_ids);
  return null;
end;
$$;
revoke execute on function public.fn_contato_esquecido_limpa_canais() from public, anon, authenticated;

create or replace trigger trg_contato_esquecido_limpa_canais
  after update of is_anonymized on public.contacts
  for each row when (new.is_anonymized and not old.is_anonymized)
  execute function public.fn_contato_esquecido_limpa_canais();

notify pgrst, 'reload schema';
