-- manifest: depois de desconectar e reconectar o Google (a mesma conta ou outra), a agenda principal volta a ser o destino dos compromissos novos quando não há nenhuma agenda de destino viva: `fn_google_catalog` deixa de exigir revisão zero e conexão única (oficial #6248), e compromisso que já terminou sem nunca ter ido ao Google deixa a fila de publicação.
--
-- 1286: O destino padrão só nascia com `calendar_selection_revision = 0` e exatamente UMA linha em
-- `calendar_connections`. O desconectar apaga as agendas mas mantém a linha e a revisão: reconectar a
-- mesma conta (revisão > 0) ou conectar outra (duas linhas) deixava a pessoa sem destino, e o
-- compromisso marcado no CRM parava de ir para o Google.
--
-- A pergunta passa a ser a certa: existe agenda de destino viva desta pessoa? Viva = marcada,
-- disponível, gravável e de conexão que não foi desconectada. `rate_limited`, `token_expired` e
-- `error` são recuo passageiro e mantêm a escolha. A tela não permite salvar sem destino, então
-- ficar sem nenhum nunca é escolha da pessoa.
--
-- Efeito nos dados: quem hoje está sem destino ganha a agenda principal na próxima leitura do
-- catálogo. Nenhuma linha muda ao aplicar. Desfazer: reaplicar a definição anterior.
-- Prova: tests/invariants/agenda-google-destino-apos-reconectar.test.ts.

create or replace function public.fn_google_catalog(p_org uuid,p_connection uuid,p_items jsonb,p_revision text)
returns void language plpgsql security definer set search_path=public, pg_temp as $$
declare conn public.calendar_connections; it jsonb; sem_destino boolean;
begin
 select * into conn from public.calendar_connections where organization_id=p_org and id=p_connection;
 if not found then raise exception 'google_connection_unavailable' using errcode='P0002';end if;
 perform 1 from public.user_organizations where organization_id=p_org and user_id=conn.user_id and revoked_at is null for update;
 if not found then raise exception 'google_owner_unavailable' using errcode='42501';end if;
 select * into conn from public.calendar_connections where organization_id=p_org and id=p_connection;
 if conn.status<>'healthy' then raise exception 'google_connection_unavailable' using errcode='42501';end if;
 if conn.calendar_selection_revision::text is distinct from p_revision then raise exception 'google_selection_stale' using errcode='PT409';end if;
 sem_destino:=not exists(select 1 from public.calendar_connection_calendars k join public.calendar_connections x on x.organization_id=k.organization_id and x.id=k.connection_id
  where k.organization_id=p_org and x.user_id=conn.user_id and x.provider='google_calendar' and x.status<>'disconnected' and k.is_destination and k.available and k.access_role in ('owner','writer'));
 for it in select value from jsonb_array_elements(p_items) loop
  insert into public.calendar_connection_calendars(organization_id,connection_id,external_calendar_id,name,time_zone,is_primary,access_role,available,catalog_checked_at,counts_for_conflicts,is_destination,allowed_conference_types)
   values(p_org,p_connection,it->>'id',coalesce(it->>'summaryOverride',it->>'summary',it->>'id'),it->>'timeZone',coalesce((it->>'primary')::boolean,false),it->>'accessRole',not coalesce((it->>'deleted')::boolean,false),now(),
    sem_destino and coalesce((it->>'primary')::boolean,false),false,case when jsonb_typeof(it->'conferenceProperties'->'allowedConferenceSolutionTypes')='array' then array(select jsonb_array_elements_text(it->'conferenceProperties'->'allowedConferenceSolutionTypes')) else null end)
   on conflict(organization_id,connection_id,external_calendar_id) do update set name=excluded.name,time_zone=excluded.time_zone,is_primary=excluded.is_primary,
    allowed_conference_types=excluded.allowed_conference_types,access_role=excluded.access_role,available=excluded.available,catalog_checked_at=excluded.catalog_checked_at,sync_next_attempt_at=now();
 end loop;
 update public.calendar_connection_calendars set available=false,catalog_checked_at=now() where organization_id=p_org and connection_id=p_connection
  and not exists(select 1 from jsonb_array_elements(p_items) v where v->>'id'=external_calendar_id);
 if sem_destino then
  update public.calendar_connection_calendars k set is_destination=false from public.calendar_connections x
   where k.organization_id=p_org and x.organization_id=k.organization_id and x.id=k.connection_id and x.user_id=conn.user_id and k.is_destination;
  update public.calendar_connection_calendars set is_destination=true where organization_id=p_org and connection_id=p_connection and is_primary and available and access_role in ('owner','writer');
 end if;
 update public.calendar_connections set calendar_selection_revision=calendar_selection_revision+1 where organization_id=p_org and id=p_connection;
end;$$;
revoke all on function public.fn_google_catalog(uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.fn_google_catalog(uuid,uuid,jsonb,text) to service_role;

-- Quem ganha o destino assim não mandou publicar o passado: o compromisso que já terminou e
-- nunca foi ao Google fica fora da fila (iria com convite por e-mail). O que já tem evento lá
-- continua sendo atualizado e removido.
create or replace view public.calendar_service_google_candidates with (security_invoker=true) as
 select a.id,a.organization_id,
  case when a.service_occurrence_id is null and not a.service_block then a.owner_user_id else coalesce(link.user_id,dest.user_id) end owner_user_id,
  a.needs_google_push,a.google_event_id,a.google_conflict,a.google_next_attempt_at
 from public.calendar_appointments a
 left join public.calendar_connections link on link.organization_id=a.organization_id and link.id=a.google_connection_id
 left join public.calendar_connection_calendars k on k.organization_id=a.organization_id and k.id=a.service_destination_calendar_id
 left join public.calendar_connections dest on dest.organization_id=k.organization_id and dest.id=k.connection_id
 where ((a.service_occurrence_id is null and not a.service_block) or a.service_publication_mode<>'none')
  and a.source<>'calendly'
  and (a.google_event_id is not null or a.ends_at>now())
  and not exists(select 1 from public.contacts c where c.organization_id=a.organization_id and c.id=a.contact_id and c.is_anonymized);
revoke all on public.calendar_service_google_candidates from public,anon,authenticated;
grant select on public.calendar_service_google_candidates to service_role;
notify pgrst,'reload schema';
