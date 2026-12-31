-- manifest: user_organizations.recebe_atendimento diz quem pode ser responsável por atendimento; quem administra a conta (membro da agência) usa o CRM sem virar dono de conversa, negócio, cliente, tarefa ou agenda
--
-- A pessoa mantém todo o acesso do papel dela; só não vira responsável por nada NOVO. O que já está no
-- nome dela não muda, e editar esse registro continua valendo (a recusa só olha TROCA de dono).
--
-- - Padrão: ligado. Membro da agência (0974) nasce, e é marcado, desligado.
-- - O backfill roda UMA vez: só quando a coluna ainda não existe, na mesma transação que a cria.
--   Reaplicar o baseline não desfaz a escolha de quem religou à mão.
-- - A régua fica nas portas que já recusam revogado e viewer. Nunca em fn_member_role_in_org nem em
--   fn_role_at_least, que decidem ACESSO.
-- - Caminho automático trata a pessoa como "sem dono"; só escolha humana é recusada.

do $hb_1322$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'user_organizations'
       and column_name = 'recebe_atendimento'
  ) then
    perform set_config('lock_timeout', '5s', true);
    alter table public.user_organizations
      add column recebe_atendimento boolean not null default true;
    update public.user_organizations set recebe_atendimento = false where membro_da_agencia;
  end if;
end
$hb_1322$;

comment on column public.user_organizations.recebe_atendimento is
  '1322: false = a pessoa usa o CRM com o papel dela, mas não vira responsável por nada novo (conversa, negócio, carteira, tarefa, agenda, conexão, distribuição). Só o servidor grava (trg_user_orgs_recebe_atendimento). Membro da agência nasce false.';

create or replace function public.fn_pode_receber_atendimento(p_org uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.user_organizations uo
     where uo.organization_id = p_org
       and uo.user_id = p_user
       and uo.revoked_at is null
       and uo.role in ('agent', 'manager', 'admin')
       and uo.recebe_atendimento
  );
$$;
revoke execute on function public.fn_pode_receber_atendimento(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_pode_receber_atendimento(uuid, uuid) to service_role;

create or replace function public.fn_user_orgs_recebe_atendimento()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if not new.recebe_atendimento and not public.fn_billing_e_servidor() then
      raise exception 'quem recebe atendimento só pode ser gravado pelo servidor' using errcode = '42501';
    end if;
    if new.membro_da_agencia then
      new.recebe_atendimento := false;
    end if;
    return new;
  end if;

  if new.recebe_atendimento is distinct from old.recebe_atendimento then
    if not public.fn_billing_e_servidor() then
      raise exception 'quem recebe atendimento só pode ser gravado pelo servidor' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.membro_da_agencia is distinct from old.membro_da_agencia then
    new.recebe_atendimento := not new.membro_da_agencia;
  end if;
  return new;
end;
$$;
revoke execute on function public.fn_user_orgs_recebe_atendimento() from public, anon, authenticated;

create or replace trigger trg_user_orgs_recebe_atendimento
  before insert or update of recebe_atendimento, membro_da_agencia on public.user_organizations
  for each row execute function public.fn_user_orgs_recebe_atendimento();

-- Religou: a fila que esperava alguém anda, como quando a pessoa fica disponível.
create or replace trigger trg_routing_recebe_atendimento
  after update of recebe_atendimento on public.user_organizations
  for each row when (new.recebe_atendimento and not old.recebe_atendimento)
  execute function public.fn_routing_availability_changed();

-- Daqui para baixo: a última definição de cada função, só com a régua nova.

create or replace function public.fn_conversation_assign(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_to_user_id uuid,
  p_reason text,
  p_expected_assignee uuid default null,
  p_enforce_expected boolean default false,
  p_source_job_id uuid default null
)
 RETURNS SETOF conversations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO public, pg_temp
AS $function$
declare
  v_from uuid;
  v_conv public.conversations%rowtype;
  v_numero uuid;
  v_trocou_de_numero boolean := false;
  v_continua uuid;
begin
  if not public.fn_support_write_allowed(p_organization_id) then raise exception 'support_readonly' using errcode='42501'; end if;
  -- #3926 — `p_source_job_id` é do RUNTIME (o turno que está executando),
  -- nunca de uma sessão de pessoa: recusar em vez de ignorar, porque ignorar
  -- em silêncio deixaria a atribuição de uma pessoa passando com o turno
  -- revogado sem ninguém saber por quê.
  if p_source_job_id is not null and auth.uid() is not null then
    raise exception 'source_job_requires_runtime_caller'
      using hint = 'p_source_job_id is set by the agent runtime, never by a user session';
  end if;
  if auth.uid() is not null
     and not public.fn_role_at_least(p_organization_id, 'agent') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'caller must be an active agent+ member of the organization';
  end if;

  if p_to_user_id is not null then
    if coalesce(public.fn_member_role_in_org(p_to_user_id, p_organization_id), 'none')
         not in ('agent','manager','admin') then
      raise exception 'assignee_not_eligible_member'
        using hint = 'target must be an active agent+ member of the organization';
    end if;
  end if;

  -- Conversa fora da visibilidade de quem chama responde como conversa
  -- inexistente (zero linhas). A regra fica no WHERE, com o dono da própria
  -- linha (reavaliado na versão nova se houver espera), nunca um valor do
  -- corpo. Service role (sem auth.uid) segue.
  --
  -- A EXCEÇÃO DA #3479: conversa SEM dono pode ser assumida por quem assume
  -- para si. Sem ela o modo "Só os seus" se morde: a conversa que nasceu do
  -- cadastro do contato tem dono nulo, o predicado do modo responde "não vejo"
  -- para dono nulo, e o claim — a operação que daria dono a ela — era recusado,
  -- com a tela dizendo "está com outro atendente" sobre uma conversa de
  -- ninguém. O termo se limita sozinho: exige dono nulo E dono novo =
  -- chamador, então conversa de colega (o caso que a 0685 protege), a
  -- transferência para terceiro e o release continuam respondendo zero linhas
  -- exatamente como antes.
  select * into v_conv
    from public.conversations
   where id = p_conversation_id
     and organization_id = p_organization_id
     and (
       auth.uid() is null
       or public.fn_can_view_conversation(organization_id, assigned_to_user_id)
       or (assigned_to_user_id is null and p_to_user_id = auth.uid()
           and p_reason = 'claim' and p_enforce_expected)
     )
   for no key update;

  if not found then
    return;
  end if;

  v_from := v_conv.assigned_to_user_id;

  if p_enforce_expected and v_from is distinct from p_expected_assignee then
    return;
  end if;

  -- 1322: quem não recebe atendimento não vira dono. Só quando o dono MUDA para a
  -- pessoa: o que já está no nome dela segue. A mensagem é a de sempre (os
  -- chamadores casam por ela) e o motivo vai em `detail`.
  if p_to_user_id is not null and p_to_user_id is distinct from v_from
     and not public.fn_pode_receber_atendimento(p_organization_id, p_to_user_id) then
    raise exception 'assignee_not_eligible_member'
      using detail = 'recebe_atendimento_desligado',
            hint = 'target must be a member who receives service';
  end if;

  -- ─── #3642: o número segue o vendedor ──────────────────────────────────────
  -- Numa empresa com um número por vendedor (`channel_routing_policies` +
  -- `channel_routing_responsibles`), a troca de dono mudava só o dono: a
  -- conversa continuava no `channel_session_id` do vendedor ANTERIOR e o envio
  -- (que sai pela sessão da conversa) fazia o vendedor novo responder pelo
  -- WhatsApp do colega. Aqui a conversa passa para o número conectado do dono
  -- novo, na MESMA transação — e como esta é a porta única da atribuição, a
  -- regra vale para Transferir (um e em lote), Assumir, MCP, automação e a
  -- passagem de carteira sem nenhum deles precisar conhecê-la.
  --
  -- QUAL número é a `fn_numero_da_transferencia` — a mesma que o diálogo de
  -- Transferir consulta para avisar antes de confirmar, então o aviso e o efeito
  -- não divergem. Nulo = o número fica (número compartilhado, número sem dono,
  -- dono novo sem número conectado do mesmo canal, grupo, ou o contato já tem
  -- conversa no número novo). A transferência nunca falha por causa do número.
  v_numero := public.fn_numero_da_transferencia(p_organization_id, p_conversation_id, p_to_user_id);
  v_trocou_de_numero := v_numero is not null;

  -- ─── #3732: e quando o número NÃO pode seguir ──────────────────────────────
  -- O caso que a 9039 deixou em pé: o contato já tem conversa no número do dono
  -- novo, então o número fica, e a conversa ficava presa com o dono novo num
  -- número que não é dele (envio em 409, "transfira para você" — já feito).
  --
  -- A conversa que está NESSE número passa para o dono novo quando estava sem
  -- dono ou com o dono ANTERIOR: é a metade que faltava para ele ter onde
  -- responder. Conversa que já é de uma TERCEIRA pessoa não é tomada — quem a
  -- assumiu no meio continua com ela, e o aviso do envio diz o nome dele. A
  -- adoção passa por esta mesma função, então o evento da linha do tempo e o
  -- resto vão junto.
  -- 1322: a conversa do outro número não vai junto para quem não recebe atendimento.
  if not v_trocou_de_numero and p_to_user_id is not null
     and public.fn_pode_receber_atendimento(p_organization_id, p_to_user_id) then
    select o.id into v_continua
      from public.conversations o
     where o.id = public.fn_conversa_que_continua(
             p_organization_id, p_conversation_id, p_to_user_id)
       and (o.assigned_to_user_id is null
            or o.assigned_to_user_id is not distinct from v_from)
       and o.assigned_to_user_id is distinct from p_to_user_id
       -- Doc 237, escolha 3-B: a conversa que a IA está atendendo fica com a
       -- IA. Sem esta condição, conversa sem dono e com a IA ativa era adotada
       -- e calada sem prazo (`bot_silenced_until = 'infinity'`), inclusive por
       -- tabela numa troca de carteira, que pula essa conversa de propósito.
       and public.comando_da_conversa(o) <> 'automatico';
  end if;

  update public.conversations
     set assigned_to_user_id = p_to_user_id,
         -- Desnormalizado JUNTO com o dono, na mesma transação: nunca existe
         -- uma janela em que id e nome discordam. NULL junto com o id quando
         -- a atribuição é removida (release) — nunca sobra um nome órfão de
         -- dono nenhum. Lido de auth.users porque quem chama esta função
         -- (RPC) não necessariamente tem acesso ao Admin API — a definer
         -- resolve por dentro.
         assigned_to_user_name = case
           when p_to_user_id is null then null
           else (select raw_user_meta_data ->> 'full_name' from auth.users where id = p_to_user_id)
         end,
         assigned_at = case when p_to_user_id is null then null else now() end,
         assignee_kind = case when p_to_user_id is null then null else 'user' end,
         status = case when p_to_user_id is null then 'open' else 'claimed' end,
         status_changed_at = now(),
         unread_count_for_assignee = 0,
         bot_silenced_until = case
           when p_reason = 'routing'  then bot_silenced_until
           when p_to_user_id is null  then (case when last_handoff_at is null
                                                 then null
                                                 else bot_silenced_until end)
           else 'infinity'::timestamptz
         end,
         -- #3642: o número acompanha o dono, e a thread do provider ANTERIOR não
         -- viaja — ela pertence ao número antigo.
         channel_session_id = case when v_trocou_de_numero then v_numero
                                   else channel_session_id end,
         provider_conversation_id = case when v_trocou_de_numero then null
                                         else provider_conversation_id end,
         updated_at = now()
   where id = p_conversation_id
   returning * into v_conv;

  insert into public.conversation_assignment_events
    (organization_id, conversation_id, from_user_id, to_user_id, changed_by, reason, source_job_id)
  values
    (p_organization_id, p_conversation_id, v_from, p_to_user_id, auth.uid(), p_reason, p_source_job_id);

  -- #3732: a conversa que continua no número do dono novo vai junto (depois do
  -- evento da conversa transferida, para a linha do tempo contar na ordem).
  if v_continua is not null then
    perform public.fn_conversation_assign(
      p_organization_id, v_continua, p_to_user_id, 'transfer', null, false, p_source_job_id);
  end if;

  return next v_conv;
end;
$function$;

create or replace function public.fn_calendar_service_configure(p_org uuid,p_actor jsonb,p_config jsonb)
returns jsonb language plpgsql security definer set search_path=public, pg_temp as $$
declare t public.calendar_event_types; item jsonb;type_id uuid:=(p_config->>'event_type_id')::uuid; cal uuid;
begin
  perform public.fn_calendar_service_assert_actor(p_org,p_actor,'manager');
  perform public.fn_calendar_service_lock(p_org);
  select * into t from public.calendar_event_types where organization_id=p_org and id=type_id for update;
  if not found then raise exception 'service_not_found' using errcode='P0002';end if;
  if t.service_revision is distinct from (p_config->>'expected_revision')::bigint then raise exception 'service_stale' using errcode='PT409';end if;
  if not exists(select 1 from pg_timezone_names where name=p_config->>'service_timezone') then raise exception 'service_timezone_invalid' using errcode='22023';end if;
  if jsonb_array_length(p_config->'schedule')>256 or jsonb_array_length(p_config->'professionals')>100
    or jsonb_array_length(p_config->'resources')>50 or jsonb_array_length(p_config->'calendar_sources')>100 then raise exception 'service_configuration_too_large' using errcode='22023';end if;
  if p_config->>'booking_mode' not in ('individual','collective_limited','collective_unlimited')
    or (p_config->>'booking_mode'='collective_limited' and not coalesce((p_config->>'service_capacity')::integer between 1 and 100000,false))
    or (coalesce((p_config->>'service_enabled')::boolean,false) and coalesce((p_config->>'is_active')::boolean,t.is_active) and (jsonb_array_length(p_config->'schedule')=0
      or (p_config->>'booking_mode'='individual' and jsonb_array_length(p_config->'professionals')=0)))
    then raise exception 'service_configuration_invalid' using errcode='22023';end if;
  if coalesce(p_config->>'service_publication_mode','none') not in ('none','service','professional')
    or (p_config->>'service_publication_mode'='service' and p_config->>'destination_calendar_id' is null)
    or (p_config->>'service_publication_mode'='professional' and jsonb_array_length(p_config->'professionals')=0)
    then raise exception 'service_publication_invalid' using errcode='22023';end if;
  for item in select value from jsonb_array_elements(p_config->'professionals') loop
    if not exists(select 1 from public.user_organizations where organization_id=p_org and user_id=(item#>>'{}')::uuid and revoked_at is null)
      then raise exception 'service_professional_unavailable' using errcode='42501';end if;
    -- 1322: quem não recebe atendimento não ENTRA; quem já estava no serviço continua.
    if exists(select 1 from public.user_organizations where organization_id=p_org and user_id=(item#>>'{}')::uuid and not recebe_atendimento)
      and not exists(select 1 from public.calendar_service_professionals where organization_id=p_org and event_type_id=type_id and user_id=(item#>>'{}')::uuid)
      then raise exception 'service_professional_unavailable' using errcode='42501',detail='recebe_atendimento_desligado';end if;
  end loop;
  for item in select value from jsonb_array_elements(p_config->'resources') loop
    if not exists(select 1 from public.calendar_resources where organization_id=p_org and id=(item->>'resource_id')::uuid and is_active
      and (item->>'units')::integer between 1 and capacity) then raise exception 'service_resource_unavailable' using errcode='22023';end if;
  end loop;
  for cal in select (value#>>'{}')::uuid from jsonb_array_elements(p_config->'calendar_sources')
    union select (p_config->>'destination_calendar_id')::uuid where p_config->>'destination_calendar_id' is not null loop
    if not exists(select 1 from public.calendar_connection_calendars k join public.calendar_connections c on c.organization_id=k.organization_id and c.id=k.connection_id
      join public.user_organizations m on m.organization_id=c.organization_id and m.user_id=c.user_id and m.revoked_at is null
      where k.organization_id=p_org and k.id=cal and k.available and c.status='healthy' and k.access_role in ('owner','writer','reader','writerWithoutPrivateAccess')
        and (cal is distinct from (p_config->>'destination_calendar_id')::uuid or k.access_role in ('owner','writer')))
      then raise exception 'service_calendar_unavailable' using errcode='42501';end if;
  end loop;
  delete from public.calendar_service_schedule where organization_id=p_org and event_type_id=type_id;
  delete from public.calendar_service_professionals where organization_id=p_org and event_type_id=type_id;
  delete from public.calendar_service_resources where organization_id=p_org and event_type_id=type_id;
  delete from public.calendar_service_calendar_sources where organization_id=p_org and event_type_id=type_id;
  for item in select value from jsonb_array_elements(p_config->'schedule') loop
    if p_config->>'booking_mode'='individual' and coalesce(item->>'capacity_rule','inherit')<>'inherit' then raise exception 'service_individual_capacity_invalid' using errcode='22023';end if;
    insert into public.calendar_service_schedule(organization_id,event_type_id,weekday,on_date,timing_kind,start_minute,end_minute,duration_minutes,capacity_rule,capacity_limit)
      values(p_org,type_id,(item->>'weekday')::integer,(item->>'on_date')::date,item->>'timing_kind',(item->>'start_minute')::integer,
        (item->>'end_minute')::integer,(item->>'duration_minutes')::integer,coalesce(item->>'capacity_rule','inherit'),(item->>'capacity_limit')::integer);
  end loop;
  insert into public.calendar_service_professionals(organization_id,event_type_id,user_id,position)
    select p_org,type_id,(p.value#>>'{}')::uuid,(p.ordem-1)::integer from jsonb_array_elements(p_config->'professionals') with ordinality as p(value,ordem);
  if exists(select 1 from public.calendar_service_schedule a join public.calendar_service_schedule b on b.organization_id=a.organization_id and b.event_type_id=a.event_type_id and a.id<b.id
    where a.organization_id=p_org and a.event_type_id=type_id and ((a.on_date is not null and a.on_date=b.on_date) or (a.on_date is null and b.on_date is null and a.weekday=b.weekday))
      and ((a.timing_kind='fixed' and b.timing_kind='fixed' and a.start_minute=b.start_minute)
        or (a.timing_kind='window' and b.timing_kind='window' and a.start_minute<b.end_minute and b.start_minute<a.end_minute)))
    then raise exception 'schedule_ambiguous' using errcode='22023';end if;
  insert into public.calendar_service_resources select p_org,type_id,(value->>'resource_id')::uuid,(value->>'units')::integer from jsonb_array_elements(p_config->'resources');
  insert into public.calendar_service_calendar_sources select p_org,type_id,(value#>>'{}')::uuid from jsonb_array_elements(p_config->'calendar_sources');
  update public.calendar_event_types set service_enabled=(p_config->>'service_enabled')::boolean,
    is_active=case when (p_config->>'service_enabled')::boolean then coalesce((p_config->>'is_active')::boolean,is_active) else is_active end,booking_mode=p_config->>'booking_mode',
    requires_confirmation=coalesce((p_config->>'requires_confirmation')::boolean,requires_confirmation),
    service_capacity=(p_config->>'service_capacity')::integer,service_timezone=p_config->>'service_timezone',
    destination_calendar_id=case when p_config->>'service_publication_mode'='service' then (p_config->>'destination_calendar_id')::uuid else null end,
    service_publication_mode=coalesce(p_config->>'service_publication_mode','none'),service_revision=service_revision+1,updated_at=now()
    where organization_id=p_org and id=type_id;
  return public.fn_calendar_service_read(p_org,type_id)||jsonb_build_object('existing_reservations_preserved',true,
    'future_reservations',(select count(*) from public.calendar_appointments where organization_id=p_org and event_type_id=type_id and starts_at>now() and status in ('pending','confirmed')));
end $$;

create or replace function public.fn_channel_routing_claim(p_org uuid,p_conversation uuid,p_channel uuid,p_user uuid,p_schedule jsonb default null,p_reason text default 'routing')
returns text language plpgsql security definer set search_path=public, pg_temp as $$
declare c public.conversations; pre_contact uuid; member_id uuid; v_policy_id uuid; v_default uuid; availability public.attendant_availability; current_load integer;
begin
 if p_reason not in('routing','handoff') then raise exception 'routing_reason_invalid' using errcode='22023';end if;
 select contact_id into pre_contact from public.conversations where organization_id=p_org and id=p_conversation;
 if not found then return 'conversation_changed';end if;
 perform public.fn_service_lock(p_org,pre_contact);
 perform pg_advisory_xact_lock(hashtextextended(p_org::text||':'||p_user::text,228));
 -- Task9: o trigger de status do canal toca conversas; ordem comum channel -> conversation.
 perform 1 from public.channel_sessions where organization_id=p_org and id=p_channel for share;
 if not found then return 'conversation_changed';end if;
 select * into c from public.conversations where organization_id=p_org and id=p_conversation for no key update;
 if not found or c.contact_id is distinct from pre_contact or c.channel_session_id is distinct from p_channel
  or c.status not in('open','pending','claimed','ai_handling') then return 'conversation_changed';end if;
 if c.assigned_to_user_id is not null then return 'already_assigned';end if;
 select id into member_id from public.user_organizations where organization_id=p_org and user_id=p_user
  and revoked_at is null and role in('agent','manager','admin') and recebe_atendimento for share;
 if not found then return 'candidate_revoked';end if;
 -- (migration 0663, issue #2331) O destino padrão do número é aceito mesmo que
 -- não esteja na lista de responsáveis: são ajustes distintos (responsáveis
 -- restringem o rodízio; o destino padrão é entrega direta).
 select id,default_assignee_user_id into v_policy_id,v_default from public.channel_routing_policies where organization_id=p_org and channel_session_id=p_channel;
 if found and p_user is distinct from v_default
  and not exists(select 1 from public.channel_routing_responsibles r where r.organization_id=p_org and r.policy_id=v_policy_id and r.user_id=p_user)
 then return 'candidate_not_allowed';end if;
 -- (migration 9062) FILA É DESTINO: com fila na conversa, a distribuição
 -- automática não sai dela. Vale para o worker de rodízio e para o handoff da IA,
 -- que entram por esta função; a atribuição MANUAL não passa aqui de propósito.
 -- Módulo `setores` desligado ⇒ a fila não manda (mesma leitura de
 -- lib/instalacao/modulos.ts: só `ligado` liga). Quem liga, usa e desliga não
 -- fica com a fila velha gravada restringindo o rodízio sem tela que a mostre.
 if c.sector_id is not null
  and exists(select 1 from public.platform_config pc where pc.chave='MODULO_SETORES' and pc.valor='ligado')
  and not exists(select 1 from public.attendant_sector_members m where m.organization_id=p_org
                  and m.sector_id=c.sector_id and m.user_id=p_user)
 then return 'candidate_not_in_sector';end if;
 select * into availability from public.attendant_availability where organization_id=p_org and user_id=p_user for share;
 if not found or not availability.is_available or (p_schedule is not null and availability.schedule is distinct from p_schedule)
 then return 'capacity_changed';end if;
 select count(*) into current_load from public.conversations where organization_id=p_org and assigned_to_user_id=p_user and status in('open','pending','claimed','ai_handling');
 if current_load>=availability.capacity then return 'capacity_changed';end if;
 perform public.fn_conversation_assign(p_org,p_conversation,p_user,p_reason,null,true);
 return 'assigned';
end;
$$;

create or replace function public.fn_automation_rodizio_atribuir(p_org uuid, p_rule uuid, p_lead uuid, p_event uuid default null)
returns jsonb
language plpgsql
security definer
set search_path to public, pg_temp
as $function$
declare
  v_fila jsonb;
  v_ultima integer;
  v_ultimo_user uuid;
  v_corte integer;
  v_user uuid;
  v_posicao integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('automation_rodizio:' || p_rule::text, 2041));

  -- Reexecução do MESMO evento: devolve a decisão já tomada, sem linha nova e
  -- sem andar a fila. Não regrava o dono: a linha e o UPDATE commitaram juntos,
  -- então a linha existir prova que o dono foi gravado — regravar só desfaria
  -- uma troca manual feita depois e dispararia outro `lead.assigned`.
  if p_event is not null then
    select h.user_id, h.member_position
      into v_user, v_posicao
      from public.automation_rodizio_atribuicoes h
     where h.organization_id = p_org and h.rule_id = p_rule and h.event_id = p_event;
    if found then
      return jsonb_build_object('user_id', v_user, 'posicao', v_posicao);
    end if;
  end if;

  -- A FILA do rodízio mora em DOIS lugares desde a #3804: no modo `rodizio` de
  -- sempre (`config.fila`) e no `fallback` do destino dinâmico
  -- (`config.fallback.fila`, com `config.fallback.modo = 'rodizio'`). A vez é a
  -- MESMA — um histórico por regra, um `pg_advisory_xact_lock` por regra —, e por
  -- isso as duas formas caem nesta leitura em vez de num rodízio paralelo.
  -- `coalesce` e não dois SELECTs: quando a ação é o modo `rodizio` de sempre, a
  -- fila é a dele; o schema recusa as duas formas na mesma regra (um rodízio por
  -- regra), então não há ambiguidade a resolver aqui.
  select coalesce(a.valor -> 'config' -> 'fila', a.valor -> 'config' -> 'fallback' -> 'fila')
    into v_fila
    from public.automation_rules r
   cross join lateral jsonb_array_elements(
           case when jsonb_typeof(r.actions) = 'array' then r.actions else '[]'::jsonb end
         ) with ordinality as a(valor, ordem)
   where r.id = p_rule
     and r.organization_id = p_org
     and a.valor ->> 'type' = 'assign_owner'
     and (a.valor -> 'config' ->> 'modo' = 'rodizio'
          or a.valor -> 'config' -> 'fallback' ->> 'modo' = 'rodizio')
   order by a.ordem
   limit 1;

  if v_fila is null or jsonb_typeof(v_fila) <> 'array' then
    return jsonb_build_object('motivo', 'sem_rodizio');
  end if;
  if jsonb_array_length(v_fila) = 0 then
    return jsonb_build_object('motivo', 'fila_vazia');
  end if;
  if not exists (select 1 from public.crm_leads l where l.id = p_lead and l.organization_id = p_org) then
    return jsonb_build_object('motivo', 'lead_nao_encontrado');
  end if;

  select h.member_position, h.user_id
    into v_ultima, v_ultimo_user
    from public.automation_rodizio_atribuicoes h
   where h.rule_id = p_rule and h.organization_id = p_org
   order by h.created_at desc, h.id desc
   limit 1;

  -- O corte é a posição ATUAL de quem recebeu por último. Se essa pessoa saiu
  -- da fila, quem vinha depois dela desceu uma casa: o corte é a posição
  -- gravada menos um, e o rodízio segue em quem vinha depois, sem recomeçar.
  select f.ordem::integer
    into v_corte
    from jsonb_array_elements(v_fila) with ordinality as f(valor, ordem)
   where f.valor ->> 'user_id' = v_ultimo_user::text
   order by f.ordem
   limit 1;
  v_corte := coalesce(v_corte, v_ultima - 1);

  select uo.user_id, f.ordem::integer
    into v_user, v_posicao
    from jsonb_array_elements(v_fila) with ordinality as f(valor, ordem)
    join public.user_organizations uo
      on uo.user_id = (f.valor ->> 'user_id')::uuid
     and uo.organization_id = p_org
     and uo.revoked_at is null
     and uo.role in ('agent', 'manager', 'admin')
     and uo.recebe_atendimento
   where f.valor -> 'pausado' is distinct from 'true'::jsonb
   order by case when v_corte is null or f.ordem > v_corte then 0 else 1 end, f.ordem
   limit 1;

  if v_user is null then
    return jsonb_build_object('motivo', 'ninguem_disponivel');
  end if;

  insert into public.automation_rodizio_atribuicoes (organization_id, rule_id, lead_id, user_id, member_position, event_id)
  values (p_org, p_rule, p_lead, v_user, v_posicao, p_event);

  update public.crm_leads
     set owner_user_id = v_user,
         owner_agent_id = null,
         owner_kind = 'user',
         assigned_at = now(),
         updated_at = now()
   where id = p_lead
     and organization_id = p_org;

  return jsonb_build_object('user_id', v_user, 'posicao', v_posicao);
end;
$function$;

create or replace function public.fn_definir_carteira_do_cliente(
  p_org uuid,
  p_actor uuid,
  p_contact uuid,
  p_dono uuid,
  p_origem text default 'manual'
)
returns uuid
language plpgsql
security definer
set search_path = pg_temp
as $$
declare
  v_ator uuid := p_actor;
  v_papel text;
  v_dono_papel text;
  v_contato_org uuid;
  v_origem text := coalesce(p_origem, 'manual');
  v_anterior uuid;
  v_conversa uuid;
  v_dono_atual uuid;
begin
  if v_origem not in ('manual', 'importacao', 'atribuicao_automatica', 'automacao') then
    raise exception 'carteira_origem_invalida' using errcode = '22023';
  end if;
  if v_ator is null then
    -- #3514: sem ator humano, quem grava é o SISTEMA — e só ele. A automação
    -- não tem sessão; o que a identifica é a origem `automacao`, que a função
    -- recusa a quem chega com ator (senão a origem do sistema virava um rótulo
    -- que qualquer manager escolhia para esconder o próprio ato).
    if v_origem <> 'automacao' then
      raise exception 'carteira_sem_ator' using errcode = '42501';
    end if;
  end if;
  if p_org is null or p_contact is null then
    raise exception 'carteira_parametro_invalido' using errcode = '22023';
  end if;

  if v_ator is not null then
    -- Quem muda: `agent`+ da MESMA organização (e membro aceito, não revogado).
    -- #3746: o Atendente entrou nesta porta, mas com ESCOPO DE POSSE — o papel
    -- sozinho não distingue "meu cliente" de "cliente do colega", e liberar o
    -- papel seco deixaria qualquer Atendente se pôr como dono do cliente de
    -- outro e levar o negócio seguinte no nome errado (o defeito do #2591).
    select uo.role into v_papel
      from public.user_organizations uo
     where uo.user_id = v_ator
       and uo.organization_id = p_org
       and uo.accepted_at is not null
       and uo.revoked_at is null;
    if v_papel is null or v_papel not in ('agent', 'manager', 'admin') then
      raise exception 'carteira_permissao_negada'
        using errcode = '42501',
              detail = 'Só atendente, manager e admin definem a carteira do cliente.';
    end if;
    if v_papel = 'agent' then
      -- A POSSE, conferida AQUI e não só na rota: esta é a porta ÚNICA de
      -- gravação (`trg_contacts_carteira_so_pelo_servidor` recusa a sessão), e
      -- um chamador novo não pode nascer sem a régua. Doc 250, escolha 1-B:
      --   • o contato já está na carteira dele → passa (pode passar adiante);
      --   • conversa do contato atribuída a ele + contato SEM dono → passa;
      --   • conversa com ele + contato na carteira de OUTRO →
      --     `carteira_permissao_negada`: tirar o cliente de um colega segue
      --     sendo do gerente (a regra do #2591 — o rodízio não leva a venda
      --     de quem atende o cliente);
      --   • nenhuma das duas → `carteira_fora_da_posse`.
      -- A rota traduz as duas recusas em 403.
      select c.carteira_user_id into v_dono_atual
        from public.contacts c
       where c.id = p_contact
         and c.organization_id = p_org;
      if v_dono_atual is distinct from v_ator then
        if not exists (
             select 1
               from public.conversations cv
              where cv.organization_id = p_org
                and cv.contact_id = p_contact
                and cv.assigned_to_user_id = v_ator
           ) then
          raise exception 'carteira_fora_da_posse'
            using errcode = '42501',
                  detail = 'O atendente só muda a carteira do cliente que já está com ele: contato na carteira dele, ou conversa atribuída a ele com o contato sem dono.';
        end if;
        if v_dono_atual is not null then
          raise exception 'carteira_permissao_negada'
            using errcode = '42501',
                  detail = 'O cliente está na carteira de outro vendedor: só manager e admin tiram o cliente da carteira de um colega.';
        end if;
      end if;
    end if;
    if v_origem = 'automacao' then
      raise exception 'carteira_origem_invalida'
        using errcode = '22023',
              detail = 'A origem automacao é do servidor, sem ator: quem chama com ator grava manual ou atribuicao_automatica.';
    end if;
  end if;

  select c.organization_id, c.carteira_user_id into v_contato_org, v_anterior
    from public.contacts c
   where c.id = p_contact;
  if v_contato_org is null then
    raise exception 'carteira_contato_nao_encontrado' using errcode = '22023';
  end if;
  if v_contato_org <> p_org then
    raise exception 'carteira_contato_de_outra_organizacao' using errcode = '42501';
  end if;

  if p_dono is not null then
    -- Quem CONTA: membro ativo da mesma org com papel de trabalho. `viewer` e
    -- membro revogado não contam — o cliente volta ao fluxo normal.
    select uo.role into v_dono_papel
      from public.user_organizations uo
     where uo.user_id = p_dono
       and uo.organization_id = p_org
       and uo.accepted_at is not null
       and uo.revoked_at is null;
    if v_dono_papel is null or v_dono_papel not in ('agent', 'manager', 'admin') then
      raise exception 'carteira_dono_invalido'
        using errcode = '22023',
              detail = 'O dono precisa ser membro ativo da mesma organização com papel agent, manager ou admin.';
    end if;
    if p_dono is distinct from v_anterior
       and not public.fn_pode_receber_atendimento(p_org, p_dono) then
      raise exception 'carteira_dono_invalido'
        using errcode = '22023',
              detail = 'recebe_atendimento_desligado';
    end if;
  end if;

  update public.contacts
     set carteira_user_id = p_dono,
         carteira_origem = case when p_dono is null then null else v_origem end,
         carteira_definida_em = case when p_dono is null then null else now() end,
         updated_at = now()
   where id = p_contact
     and organization_id = p_org;

  -- Os negócios ABERTOS sem dono do contato vão para o dono da carteira; os que
  -- já têm dono não mudam (ninguém perde carteira por causa de uma carteira).
  if p_dono is not null then
    update public.crm_leads
       set owner_user_id = p_dono,
           owner_kind = 'user',
           assigned_at = coalesce(assigned_at, now())
     where organization_id = p_org
       and contact_id = p_contact
       and status = 'open'
       and owner_user_id is null
       and owner_agent_id is null;

    -- ─── #3642: a carteira leva as conversas abertas ─────────────────────────
    -- Só as que estavam com o dono ANTERIOR da carteira (ou sem dono): conversa
    -- que já é de outra pessoa não é roubada por uma troca de carteira. Passa
    -- pela MESMA porta da transferência, então a conversa, o evento na linha do
    -- tempo e o número do vendedor andam juntos — e `reason` fica no vocabulário
    -- fechado da tabela de eventos ('transfer').
    if p_dono is distinct from v_anterior then
      for v_conversa in
        select c.id
          from public.conversations c
         where c.organization_id = p_org
           and c.contact_id = p_contact
           and c.status in ('open', 'pending', 'claimed', 'ai_handling')
           and (c.assigned_to_user_id is null or c.assigned_to_user_id = v_anterior)
           -- Doc 237, escolha 3-B: a conversa que a IA está atendendo fica com a
           -- IA. Quem diz isso é `comando_da_conversa` (a mesma regra da tela e
           -- do motor), não o status: a IA atende conversa `open` sem dono, e
           -- `ai_handling` quase não é escrito. Passá-la aqui a deixaria
           -- "assumida" e a IA calada sem prazo. Quando a IA passar a conversa
           -- para humano, o dono da carteira já é o vendedor novo.
           and public.comando_da_conversa(c) <> 'automatico'
         order by c.id
      loop
        perform public.fn_conversation_assign(p_org, v_conversa, p_dono, 'transfer');
      end loop;
    end if;
  end if;

  return p_dono;
end;
$$;

create or replace function public.fn_assumir_carteira_vazia(
  p_org uuid,
  p_actor uuid,
  p_contact uuid
)
returns uuid
language plpgsql
security definer
set search_path = pg_temp
as $$
declare
  v_dono uuid;
  v_pessoal boolean;
  v_mesclado uuid;
begin
  if p_org is null or p_actor is null or p_contact is null then
    raise exception 'carteira_parametro_invalido' using errcode = '22023';
  end if;

  select c.carteira_user_id, c.is_personal, c.is_merged_into
    into v_dono, v_pessoal, v_mesclado
    from public.contacts c
   where c.id = p_contact
     and c.organization_id = p_org
   for update;

  if not found then
    return null;
  end if;
  if v_dono is not null or coalesce(v_pessoal, false) or v_mesclado is not null then
    return null;
  end if;

  -- 1322: quem não recebe atendimento não leva o cliente para a própria carteira.
  if not public.fn_pode_receber_atendimento(p_org, p_actor) then
    return null;
  end if;

  return public.fn_definir_carteira_do_cliente(p_org, p_actor, p_contact, p_actor, 'manual');
end;
$$;

create or replace function public.fn_crm_lead_nasce_na_carteira()
returns trigger
language plpgsql
security definer
set search_path = pg_temp
as $$
declare
  v_dono uuid;
begin
  -- Regra da issue: negócio que já tem dono não muda. Ninguém perde carteira
  -- por um gatilho, e o dono de IA segue tocando o que está tocando.
  if new.owner_user_id is not null or new.owner_agent_id is not null then
    return new;
  end if;
  if new.contact_id is null then
    return new;
  end if;

  select c.carteira_user_id into v_dono
    from public.contacts c
   where c.id = new.contact_id
     and c.organization_id = new.organization_id;
  -- Sem carteira (ou dono que saiu da equipe / que só lê) nada muda: é o
  -- rodízio de hoje que decide, como antes desta migration.
  if v_dono is null then
    return new;
  end if;
  perform 1
    from public.user_organizations uo
   where uo.user_id = v_dono
     and uo.organization_id = new.organization_id
     and uo.accepted_at is not null
     and uo.revoked_at is null
     and uo.role in ('agent', 'manager', 'admin')
     and uo.recebe_atendimento;
  if not found then
    return new;
  end if;

  new.owner_user_id := v_dono;
  new.owner_kind := 'user';
  new.assigned_at := coalesce(new.assigned_at, now());
  return new;
end;
$$;

create or replace function public.fn_lead_so_liga_a_propria_empresa()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_mudou_org boolean := tg_op = 'UPDATE' and new.organization_id is distinct from old.organization_id;
begin
  if new.contact_id is not null
     and (tg_op = 'INSERT' or v_mudou_org or new.contact_id is distinct from old.contact_id)
     and not exists (
       select 1 from public.contacts c
        where c.id = new.contact_id
          and c.organization_id = new.organization_id
     )
  then
    raise exception 'Contato não encontrado.' using errcode = 'PT404';
  end if;

  if new.owner_user_id is not null
     and (tg_op = 'INSERT' or v_mudou_org or new.owner_user_id is distinct from old.owner_user_id)
     and not exists (
       select 1 from public.user_organizations uo
        where uo.user_id = new.owner_user_id
          and uo.organization_id = new.organization_id
          and uo.revoked_at is null
          and uo.role <> 'viewer'
     )
  then
    raise exception 'Responsável não é um atendente ativo desta organização.' using errcode = 'PT422';
  end if;

  -- 1322: última rede. Negócio NOVO no nome de quem não recebe atendimento nasce sem
  -- dono; troca de dono para a pessoa é recusada à sessão e ignorada no servidor
  -- (automação, importação): nunca derruba a gravação. Só quando o dono muda.
  if new.owner_user_id is not null
     and (tg_op = 'INSERT' or new.owner_user_id is distinct from old.owner_user_id)
     and exists (
       select 1 from public.user_organizations uo
        where uo.user_id = new.owner_user_id
          and uo.organization_id = new.organization_id
          and not uo.recebe_atendimento
     )
  then
    if tg_op = 'INSERT' then
      new.owner_user_id := null;
      new.owner_kind := case when new.owner_agent_id is null then null else 'ai' end;
      new.assigned_at := case when new.owner_agent_id is null then null else new.assigned_at end;
    elsif auth.uid() is not null then
      raise exception 'Esta pessoa não recebe atendimento.' using errcode = 'PT422';
    else
      new.owner_user_id := old.owner_user_id;
      new.owner_agent_id := old.owner_agent_id;
      new.owner_kind := old.owner_kind;
      new.assigned_at := old.assigned_at;
    end if;
  end if;

  return new;
end;
$$;

create or replace function public.fn_crm_tasks_vinculos_da_organizacao()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.lead_id is not null
     and (tg_op = 'INSERT' or new.lead_id is distinct from old.lead_id or new.organization_id is distinct from old.organization_id)
     and exists (
       select 1 from public.crm_leads p
        where p.id = new.lead_id
          and p.organization_id is distinct from new.organization_id
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;

  if new.contact_id is not null
     and (tg_op = 'INSERT' or new.contact_id is distinct from old.contact_id or new.organization_id is distinct from old.organization_id)
     and exists (
       select 1 from public.contacts p
        where p.id = new.contact_id
          and p.organization_id is distinct from new.organization_id
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;

  if new.assigned_to is not null
     and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to or new.organization_id is distinct from old.organization_id)
     and not exists (
       select 1 from public.user_organizations uo
        where uo.user_id = new.assigned_to
          and uo.organization_id = new.organization_id
          and uo.revoked_at is null
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;

  -- 1322: tarefa não fica no nome de quem não recebe atendimento. Nova nasce sem
  -- responsável; troca mantém o anterior. Sem erro: gravam aqui fluxo, cadência e IA.
  if new.assigned_to is not null
     and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to)
     and exists (
       select 1 from public.user_organizations uo
        where uo.user_id = new.assigned_to
          and uo.organization_id = new.organization_id
          and not uo.recebe_atendimento
     )
  then
    new.assigned_to := case when tg_op = 'INSERT' then null else old.assigned_to end;
  end if;

  if new.recurrence_source_id is not null
     and (tg_op = 'INSERT' or new.recurrence_source_id is distinct from old.recurrence_source_id or new.organization_id is distinct from old.organization_id)
     and not exists (
       select 1 from public.crm_tasks s
        where s.id = new.recurrence_source_id
          and s.organization_id = new.organization_id
          and s.recurrence is not null
          and s.recurrence_source_id is null
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;

  if new.followup_enrollment_id is not null
     and (tg_op = 'INSERT' or new.followup_enrollment_id is distinct from old.followup_enrollment_id or new.organization_id is distinct from old.organization_id)
     and not exists (
       select 1 from public.followup_enrollments fe
        where fe.id = new.followup_enrollment_id
          and fe.organization_id = new.organization_id
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;
  if new.demanda_id is not null
     and (tg_op = 'INSERT' or new.demanda_id is distinct from old.demanda_id or new.organization_id is distinct from old.organization_id)
     and exists (
       select 1 from public.demandas d
        where d.id = new.demanda_id
          and d.organization_id is distinct from new.organization_id
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;
  return new;
end;
$$;

create or replace function public.fn_dono_da_conexao_valido()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.owner_user_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.owner_user_id is not distinct from old.owner_user_id
     and new.organization_id = old.organization_id then
    return new;
  end if;
  if not exists (
    select 1 from public.user_organizations uo
     where uo.organization_id = new.organization_id
       and uo.user_id = new.owner_user_id
       and uo.revoked_at is null
       and uo.role in ('agent', 'manager', 'admin')) then
    raise exception 'channel_owner_not_member' using errcode = '23514';
  end if;
  if not public.fn_pode_receber_atendimento(new.organization_id, new.owner_user_id) then
    raise exception 'channel_owner_not_member'
      using errcode = '23514', detail = 'recebe_atendimento_desligado';
  end if;
  return new;
end;
$$;

create or replace function public.fn_definir_dono_da_conexao(p_org uuid, p_channel uuid, p_user uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_anterior uuid;
begin
  if auth.uid() is null or not public.fn_role_at_least(p_org, 'admin')
     or not public.fn_support_write_allowed(p_org) then
    raise exception 'channel_owner_forbidden' using errcode = '42501';
  end if;
  if not public.fn_session_mfa_proven() then
    raise exception 'channel_owner_mfa_required' using errcode = '42501';
  end if;
  select owner_user_id into v_anterior from public.channel_sessions
   where organization_id = p_org and id = p_channel and archived_at is null
   for update;
  if not found then raise exception 'channel_owner_channel_not_found' using errcode = 'P0002'; end if;
  if p_user is not null and not exists (
    select 1 from public.user_organizations
     where organization_id = p_org and user_id = p_user
       and revoked_at is null and role in ('agent', 'manager', 'admin')) then
    raise exception 'channel_owner_not_member' using errcode = '22023';
  end if;
  if p_user is not null and p_user is distinct from v_anterior
     and not public.fn_pode_receber_atendimento(p_org, p_user) then
    raise exception 'channel_owner_not_member'
      using errcode = '22023', detail = 'recebe_atendimento_desligado';
  end if;
  update public.channel_sessions set owner_user_id = p_user
   where organization_id = p_org and id = p_channel;
  return jsonb_build_object('channel_session_id', p_channel, 'owner_user_id', p_user,
                            'anterior', v_anterior);
end;
$$;

create or replace function public.fn_set_channel_routing(
  p_org uuid,p_channel uuid,p_users uuid[],p_reset boolean default false,
  p_mode text default null,p_default_assignee uuid default null)
returns jsonb language plpgsql security definer set search_path=public, pg_temp as $$
declare v_policy_id uuid; v_mode text; requested_count integer; found_count integer;
begin
 if auth.uid() is null or not public.fn_role_at_least(p_org,'manager') or not public.fn_support_write_allowed(p_org)
 then raise exception 'routing_forbidden' using errcode='42501';end if;
 if not public.fn_session_mfa_proven() then raise exception 'routing_mfa_required' using errcode='42501';end if;
 if p_users is null or cardinality(p_users)>1000 or array_position(p_users,null) is not null then
  raise exception 'routing_invalid_members' using errcode='22023';end if;
 if p_mode is not null and p_mode not in('manual','round_robin','load') then
  raise exception 'routing_invalid_mode' using errcode='22023';end if;
 -- Leitores de claim usam SHARE nesta identidade, inclusive na ausência de policy.
 perform 1 from public.channel_sessions where organization_id=p_org and id=p_channel and archived_at is null for update;
 if not found then raise exception 'routing_channel_not_found' using errcode='P0002';end if;
 if p_reset then
  delete from public.channel_routing_policies where organization_id=p_org and channel_session_id=p_channel;
  v_mode:=null;
 else
  select count(distinct x) into requested_count from unnest(p_users) x;
  perform 1 from public.user_organizations where organization_id=p_org and user_id=any(p_users)
   and revoked_at is null and role in('agent','manager','admin') order by user_id for share;
  get diagnostics found_count=row_count;
  if found_count<>requested_count then raise exception 'routing_invalid_members' using errcode='22023';end if;
  -- O destino padrão passa pela MESMA régua dos responsáveis: membro ativo.
  if p_default_assignee is not null then
   perform 1 from public.user_organizations where organization_id=p_org and user_id=p_default_assignee
    and revoked_at is null and role in('agent','manager','admin') for share;
   if not found then raise exception 'routing_invalid_members' using errcode='22023';end if;
  end if;
  -- 1322: ninguém que não recebe atendimento ENTRA na lista nem vira padrão. Quem já
  -- estava continua gravado (a distribuição o ignora): salvar não apaga configuração.
  if exists(
   select 1 from public.user_organizations uo where uo.organization_id=p_org and not uo.recebe_atendimento
    and ((uo.user_id=any(p_users) and not exists(select 1 from public.channel_routing_responsibles r
       join public.channel_routing_policies p on p.id=r.policy_id and p.organization_id=r.organization_id
       where r.organization_id=p_org and p.channel_session_id=p_channel and r.user_id=uo.user_id))
     or (uo.user_id=p_default_assignee and not exists(select 1 from public.channel_routing_policies p
       where p.organization_id=p_org and p.channel_session_id=p_channel and p.default_assignee_user_id=uo.user_id)))
  ) then raise exception 'routing_invalid_members' using errcode='22023',detail='recebe_atendimento_desligado';end if;
  insert into public.channel_routing_policies(organization_id,channel_session_id,distribution_mode,default_assignee_user_id)
   values(p_org,p_channel,p_mode,p_default_assignee)
   on conflict(organization_id,channel_session_id) do update set distribution_mode=excluded.distribution_mode,
    default_assignee_user_id=excluded.default_assignee_user_id,updated_at=now() returning id into v_policy_id;
  delete from public.channel_routing_responsibles where organization_id=p_org and channel_routing_responsibles.policy_id=v_policy_id;
  insert into public.channel_routing_responsibles(organization_id,policy_id,user_id)
   select p_org,v_policy_id,x from(select distinct unnest(p_users) x) users;
  v_mode:=p_mode;
 end if;
 perform public.fn_wake_channel_routing(p_org,p_channel);
 return jsonb_build_object('channel_session_id',p_channel,'policy_id',v_policy_id,
  'mode',case when p_reset then 'legacy_unconfigured' when cardinality(p_users)=0 then 'restricted_empty' else 'restricted' end,
  'user_ids',case when p_reset then '[]'::jsonb else to_jsonb(p_users) end,
  'distribution_mode',to_jsonb(v_mode),
  'default_assignee_user_id',to_jsonb(case when p_reset then null else p_default_assignee end));
end;
$$;

create or replace function public.fn_service_inbound(p_message uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
 m public.messages;
 c public.conversations;
 d public.demandas;
 reopened boolean;
 keep_owner boolean;
 pre_contact uuid;
begin
 select * into m from public.messages where id = p_message;
 if not found or m.direction <> 'inbound' or m.service_revision is not null then return; end if;
 select * into c from public.conversations where id = m.conversation_id;
 if not found or c.organization_id is distinct from m.organization_id
    or c.channel_session_id is distinct from m.channel_session_id
    or not exists(select 1 from public.channel_sessions where id=m.channel_session_id and organization_id=m.organization_id)
 then raise exception 'service_scope_mismatch' using errcode='23503'; end if;
 -- #2729 — GRUPO: sem demanda (grupo não tem funil, como no desenho aprovado),
 -- mas COM o carimbo do episódio, que faltava e esvaziava o histórico do turno:
 -- `getLeadContext` só inclui recebida com `messages.service_revision =
 -- c.service_revision`, e a saída cedo daqui deixava TODA recebida de grupo com
 -- revisão nula.
 --
 -- A conversa ENCERRADA continua saindo cedo: quem reabre grupo é o ingest
 -- (`reabrirSeFechada`, em lib/grupos/ingest.ts), DEPOIS do insert, e carimbar
 -- aqui poria a mensagem no episódio VELHO — a revisão sobe na reabertura.
 if c.is_group or coalesce(c.group_chat_id,'') like '%@g.us' then
   if c.status in ('closed','resolved','archived') then return; end if;
   -- Conversa de grupo anterior a este carimbo nasce sem `service_started_at`, e
   -- `messages.sent_at >= NULL` nunca é verdade: toda enviada sairia do
   -- histórico. O campo passa a valer a partir da primeira mensagem que chega.
   if c.service_started_at is null then
     update public.conversations set service_started_at=m.sent_at
      where id=c.id and organization_id=c.organization_id returning * into c;
   end if;
   update public.messages set service_revision=c.service_revision
    where id=m.id and organization_id=c.organization_id;
   return;
 end if;

 if c.contact_id is distinct from m.contact_id
    or not exists(select 1 from public.contacts where id=m.contact_id and organization_id=m.organization_id)
 then raise exception 'service_scope_mismatch' using errcode='23503'; end if;
 pre_contact:=c.contact_id;
 perform public.fn_service_lock(c.organization_id,c.contact_id);
 select * into c from public.conversations where id=m.conversation_id and organization_id=m.organization_id for no key update;
 if c.contact_id is distinct from pre_contact then raise exception 'service_contact_changed' using errcode='40001'; end if;
 if m.sent_at <= c.service_closed_at then return; end if;
 reopened := c.status in ('closed','resolved','archived');
 -- Só quando a empresa ligou "a conversa fica com quem atendeu". O caminho é o
 -- de lib/schemas/routing.ts, e só o booleano true liga: chave ausente ou com
 -- outro valor = o comportamento de sempre (volta para a fila).
 keep_owner := reopened and c.assigned_to_user_id is not null
   and coalesce((select o.settings->'routing'->'conversation_stays_with_attendant' = 'true'::jsonb
                   from public.organizations o where o.id = c.organization_id), false)
   and coalesce(public.fn_member_role_in_org(c.assigned_to_user_id,c.organization_id),'none')
     in ('agent','manager','admin')
   -- 1322: quem deixou de receber atendimento não ganha o episódio novo.
   and public.fn_pode_receber_atendimento(c.organization_id,c.assigned_to_user_id);
 if not reopened then
   select x.* into d from public.demandas x join public.demanda_conversas dc on dc.demanda_id=x.id
    where x.id=c.current_demanda_id and x.organization_id=c.organization_id and x.contact_id=c.contact_id
      and dc.organization_id=c.organization_id and dc.conversation_id=c.id
      and dc.service_revision=c.service_revision and x.fechada_em is null;
 end if;
 if d.id is null then
   insert into public.demandas
     (organization_id,contact_id,aberta_em,origem,estado,dono_kind,dono_user_id,proximo_passo)
    values(c.organization_id,c.contact_id,m.sent_at,'inbound','aberta',
      case when keep_owner then 'humano' else 'ia' end,
      case when keep_owner then c.assigned_to_user_id else null end,
      'Responder à nova mensagem do cliente') returning * into d;
 end if;
 if reopened then
   update public.conversations set
     status=case when keep_owner then 'claimed' else 'open' end,
     status_changed_at=clock_timestamp(),
     service_revision=service_revision+1,service_started_at=m.sent_at,
     assigned_to_user_id=case when keep_owner then c.assigned_to_user_id else null end,
     -- O relógio do episódio NOVO, não o do encerrado: o prazo de devolução
     -- automática à IA (handoff_return_after_minutes) conta a partir do
     -- último sinal humano, e assigned_at é um deles. Guardar o do episódio
     -- antigo devolveria a conversa à IA no primeiro tick do cron.
     assigned_at=case when keep_owner then clock_timestamp() else null end,
     assignee_kind=case when keep_owner then 'user' else null end,
     bot_silenced_until=case when keep_owner then 'infinity'::timestamptz else c.bot_silenced_until end,
     active_ai_agent_id=null,
     current_demanda_id=d.id
    where id=c.id and organization_id=c.organization_id returning * into c;
 else
   update public.conversations set
     service_revision=service_revision+case when current_demanda_id is not null and current_demanda_id<>d.id then 1 else 0 end,
     service_started_at=case when current_demanda_id is not null and current_demanda_id<>d.id then m.sent_at else coalesce(service_started_at,m.sent_at) end,
     current_demanda_id=d.id
    where id=c.id and organization_id=c.organization_id returning * into c;
 end if;
 insert into public.demanda_conversas(organization_id,demanda_id,conversation_id,service_revision)
  values(c.organization_id,d.id,c.id,c.service_revision) on conflict(demanda_id,conversation_id)
  do update set service_revision=excluded.service_revision;
 update public.messages set service_revision=c.service_revision,demanda_id=d.id,demanda_revision=d.revision
  where id=m.id and organization_id=c.organization_id;
end; $$;

create or replace function public.fn_adotar_tipos_de_agendamento_sem_dono()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  -- Só o primeiro membro ATIVO da organização.
  --
  -- ⚠️ As duas condições nasceram de um caso que a predição pegou antes do commit: sem
  -- `new.revoked_at is null`, uma linha que JÁ nasce revogada adota os tipos e o dono padrão
  -- da agenda vira alguém que nunca esteve lá. E contar TODOS em vez de só os ativos criaria
  -- o furo simétrico: numa org com um ex-membro, o primeiro membro de verdade veria contagem
  -- 2 e não adotaria nada — a org ficaria órfã para sempre.
  --
  -- `= 1` e não `> 0`: neste ponto a linha nova já está na tabela, então o primeiro ativo
  -- vê contagem 1.
  -- 1322: conta só quem RECEBE atendimento; a agência que cria a conta não adota nada.
  if new.revoked_at is null and new.recebe_atendimento
     and (select count(*) from public.user_organizations u
           where u.organization_id = new.organization_id
             and u.revoked_at is null
             and u.recebe_atendimento) = 1 then
    update public.calendar_event_types
       set default_owner_user_id = new.user_id
     where organization_id = new.organization_id
       and default_owner_user_id is null;
  end if;
  return new;
end
$fn$;

create or replace function public.fn_calendly_dono(p_org uuid, p_email text, p_padrao uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select m.user_id
       from public.user_organizations m
       join auth.users u on u.id = m.user_id
      where m.organization_id = p_org
        and m.revoked_at is null
        and m.recebe_atendimento
        and p_email is not null
        and lower(u.email) = lower(p_email)
      limit 1),
    (select m.user_id
       from public.user_organizations m
      where m.organization_id = p_org
        and m.user_id = p_padrao
        and m.revoked_at is null
        and m.recebe_atendimento
      limit 1)
  );
$$;

create or replace function public.fn_calendar_service_person_available(p_org uuid,p_owner uuid,p_start timestamptz,p_end timestamptz,p_ignore uuid default null,p_type uuid default null)
returns boolean language plpgsql stable security definer set search_path=public, pg_temp as $$
declare schedule jsonb;zone text; local_start timestamp;local_end timestamp;day_date date;start_min integer;end_min integer;windows int4multirange;
begin
  if not exists(select 1 from public.user_organizations where organization_id=p_org and user_id=p_owner and revoked_at is null) then return false;end if;
  -- 1322: quem não recebe atendimento não tem vaga nova; remarcar o que já é da pessoa segue valendo.
  if exists(select 1 from public.user_organizations where organization_id=p_org and user_id=p_owner and not recebe_atendimento)
    and not exists(select 1 from public.calendar_appointments where organization_id=p_org and id=p_ignore and owner_user_id=p_owner) then return false;end if;
  select a.schedule into schedule from public.attendant_availability a where a.organization_id=p_org and a.user_id=p_owner and a.is_available;
  if not found or jsonb_typeof(schedule->'windows')<>'array' then return false;end if;
  zone:=coalesce(nullif(schedule->>'timezone',''),'America/Sao_Paulo');
  if not exists(select 1 from pg_timezone_names where name=zone) then return false;end if;
  local_start:=p_start at time zone zone;local_end:=p_end at time zone zone;day_date:=local_start::date;
  if local_end::date<>day_date and local_end::time<>'00:00:00' then return false;end if;
  start_min:=extract(hour from local_start)::int*60+extract(minute from local_start)::int;
  end_min:=case when local_end::date<>day_date then 1440 else extract(hour from local_end)::int*60+extract(minute from local_end)::int end;
  if end_min<=start_min then return false;end if;
  select range_agg(r) into windows from (
    select int4range(split_part(w->>'start',':',1)::int*60+split_part(w->>'start',':',2)::int,
      case when w->>'end'='23:59' then 1440 else split_part(w->>'end',':',1)::int*60+split_part(w->>'end',':',2)::int end,'[)') r
      from jsonb_array_elements(schedule->'windows') w where (w->>'dow')::int=extract(dow from local_start)::int
    union all select int4range(start_minute,end_minute,'[)') from public.calendar_availability_exceptions
      where organization_id=p_org and user_id=p_owner and exception_date=day_date and not is_unavailable
  ) x;
  if not coalesce(windows @> int4range(start_min,end_min,'[)'),false) then return false;end if;
  if exists(select 1 from public.calendar_availability_exceptions where organization_id=p_org and user_id=p_owner and exception_date=day_date and is_unavailable
    and start_minute<end_min and end_minute>start_min) then return false;end if;
  if exists(select 1 from public.calendar_appointments where organization_id=p_org and owner_user_id=p_owner and id is distinct from p_ignore
    and status in ('pending','confirmed') and starts_at<p_end and ends_at>p_start
    and not (p_type is not null and event_type_id=p_type
      and starts_at-make_interval(mins=>(select buffer_before_minutes from public.calendar_event_types where organization_id=p_org and id=p_type))=p_start
      and ends_at+make_interval(mins=>(select buffer_after_minutes from public.calendar_event_types where organization_id=p_org and id=p_type))=p_end
      and service_occurrence_id is not null and service_booking_mode in ('collective_limited','collective_unlimited'))) then return false;end if;
  if exists(select 1 from public.calendar_service_blocks where organization_id=p_org and scope_kind='professional' and owner_user_id=p_owner and archived_at is null
    and starts_at<p_end and ends_at>p_start) then return false;end if;
  return true;
exception when invalid_text_representation or data_exception then return false;
end $$;
