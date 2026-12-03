-- manifest: `fn_reserve_channel_connection` com onboarding prefere a linha WAHA de onboarding viva à arquivada (`order by (archived_at is not null), created_at`): com uma arquivada mais antiga e uma viva, ressuscitava a arquivada ao lado da viva. A arquivada continua escolhida quando é a única. Prova em `tests/invariants/reserva-do-onboarding-prefere-linha-viva.test.ts`.
-- 1084 — A reserva do onboarding prefere a linha viva (D-249, defeito antigo, fork Hiperbold).
--
-- O defeito. No ramo de onboarding a reserva pegava a linha WAHA de onboarding mais antiga da organização,
-- arquivada ou não (`order by created_at limit 1`). Com uma arquivada mais velha e uma viva, a viva ficava de
-- lado e a arquivada era ressuscitada pelo finish: duas conexões vivas de onboarding.
--
-- A correção. Só a ordem muda: a viva vence; a arquivada volta quando é a única (a ressurreição pelo
-- onboarding é desenho, ver a PARTE 4 da 0910 e `tests/unit/canal-arquivado-caminho-de-volta.test.ts`).
-- A reserva continua sem desarquivar: quem desarquiva é `fn_finish_channel_connection` (service_role), e
-- `lib/channels/connect-waha.ts` passa a auditar `channel.reactivated` pelo que o finish devolve.
-- Corpo copiado da ÚLTIMA definição do baseline (a da 9036, com `fn_vaga_ao_reviver_canal`), mais
-- `pg_temp` no search_path. Grants iguais (authenticated).
--
-- No baseline: apêndice idêntico, antes da VARREDURA anon (cria função).

create or replace function public.fn_reserve_channel_connection(p_org uuid,p_key uuid,p_hash text,p_display_name text default null,p_onboarding boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare receipt public.channel_connection_requests; channel public.channel_sessions; token uuid:=gen_random_uuid();
begin
 if auth.uid() is null or not public.fn_role_at_least(p_org,'admin') or not public.fn_support_write_allowed(p_org)
 then raise exception 'connection_forbidden' using errcode='42501';end if;
 if not public.fn_session_mfa_proven() then raise exception 'connection_mfa_required' using errcode='42501';end if;
 if p_key is null or p_hash is null or length(p_hash)<>64 or length(coalesce(p_display_name,''))>100 then
  raise exception 'connection_invalid_request' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,2281));
 delete from public.channel_connection_requests where organization_id=p_org and idempotency_key=p_key
  and state='succeeded' and updated_at<now()-interval '24 hours';
 select * into receipt from public.channel_connection_requests where organization_id=p_org and idempotency_key=p_key for update;
 if found then
  if receipt.request_hash<>p_hash then raise exception 'idempotency_conflict' using errcode='22023';end if;
  if receipt.state='succeeded' then
   select * into channel from public.channel_sessions where organization_id=p_org and id=receipt.channel_session_id;
   return jsonb_build_object('replay',true,'channel',to_jsonb(channel),'receipt_id',receipt.id);
  end if;
  if receipt.state='processing' and receipt.lease_until>now() then
   raise exception 'connection_in_progress' using errcode='55P03';end if;
  select * into channel from public.channel_sessions where organization_id=p_org and id=receipt.channel_session_id for update;
  if not found then raise exception 'connection_reservation_missing' using errcode='P0002';end if;
 else
  if p_onboarding then
   select * into channel from public.channel_sessions where organization_id=p_org and provider='waha'
    and (metadata->>'onboarding'='true' or waha_session_name='org_'||left(p_org::text,8))
    -- 1084: a linha viva vence a arquivada; a arquivada só volta quando é a única (ressurreição pelo
    -- onboarding é desenho). Sem isto, uma arquivada mais antiga era ressuscitada ao lado de uma viva.
    order by (archived_at is not null), created_at limit 1 for update;
  end if;
  if channel.id is null then
   insert into public.channel_sessions(organization_id,waha_session_name,display_name,engine,webhook_path_token,
     webhook_secret_encrypted,status,last_status_change_at,consecutive_health_fails,daily_message_limit,metadata)
   values(p_org,'org_'||left(replace(p_org::text,'-',''),8)||'_'||replace(gen_random_uuid()::text,'-',''),p_display_name,'NOWEB',
     replace(gen_random_uuid()::text,'-',''),'\x00'::bytea,'STARTING',now(),0,250,
     '{"ai_gate":"allowlist","ai_gate_mode":"pre_go_live","ai_test_phone_numbers":[]}'::jsonb
     || case when p_onboarding then '{"onboarding":true}'::jsonb else '{}'::jsonb end) returning * into channel;
  end if;
  if exists(select 1 from public.channel_connection_requests where organization_id=p_org and channel_session_id=channel.id
    and (state='processing' and lease_until>now())) then raise exception 'connection_in_progress' using errcode='55P03';end if;
  insert into public.channel_connection_requests(organization_id,idempotency_key,request_hash,channel_session_id)
   values(p_org,p_key,p_hash,channel.id) returning * into receipt;
 end if;
 if exists(select 1 from public.channel_connection_requests where organization_id=p_org and channel_session_id=channel.id
   and id<>receipt.id and (state='processing' and lease_until>now())) then raise exception 'connection_in_progress' using errcode='55P03';end if;
 update public.channel_connection_requests set state='processing',lease_token=token,lease_until=now()+interval '5 minutes',
  remote_created=false,updated_at=now() where organization_id=p_org and id=receipt.id;
 -- 9036: reviver a linha morta e sem número volta a ocupar a vaga do plano.
 perform public.fn_vaga_ao_reviver_canal(p_org,channel.id);
 update public.channel_sessions set status='STARTING',status_reason='connection_pending',last_status_change_at=now()
  where organization_id=p_org and id=channel.id returning * into channel;
 return jsonb_build_object('replay',false,'channel',to_jsonb(channel),'receipt_id',receipt.id,'lease_token',token);
end;
$$;

comment on function public.fn_reserve_channel_connection(uuid,uuid,text,text,boolean) is
  'Reserva idempotente da conexão WAHA (lease). Com onboarding reaproveita a linha de onboarding da organização, preferindo a viva à arquivada (1084, D-249); não desarquiva: quem desarquiva é fn_finish_channel_connection (service_role).';

revoke all on function public.fn_reserve_channel_connection(uuid,uuid,text,text,boolean) from public, anon;
grant execute on function public.fn_reserve_channel_connection(uuid,uuid,text,text,boolean) to authenticated;
