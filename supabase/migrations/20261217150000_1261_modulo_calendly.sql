-- manifest: módulo Calendly: tenant_integrations aceita provider 'calendly'; calendar_appointments aceita source 'calendly' e ganha external_ref (URI do convidado no Calendly, única por organização); reunião do Calendly nunca entra na fila de envio ao Google (o evento já existe lá) e não é recusada por sobreposição (o horário foi decidido no Calendly)
--
-- Por que reaproveitar tenant_integrations (DIRC: integrar): ela já guarda, por
-- organização e provedor, o token cifrado (oauth_access_token_encrypted), o
-- caminho secreto do webhook (webhook_path_token), o segredo de assinatura
-- cifrado (webhook_secret_encrypted), as assinaturas (webhook_subscriptions) e a
-- configuração (store_metadata, com schema em lib/calendly/configuracao.ts). As
-- políticas de leitura e escrita (gerente+) já existem.
--
-- Por que external_ref na própria reunião, e não tabela nova: o URI do convidado
-- é atributo da reunião. O índice único parcial é o dedupe do webhook (o
-- reenvio do mesmo invitee.created bate em 23505) e o ponteiro do cancelamento.
--
-- Por que a view de candidatos ao Google exclui 'calendly': o Calendly já criou
-- o evento na agenda de quem atende. Sem o filtro, o cron agenda-google-push
-- criaria um SEGUNDO evento (fn_google_appointment 'claim' inventa o id quando
-- google_event_id é nulo).

alter table public.tenant_integrations drop constraint if exists tenant_integrations_provider_check;
alter table public.tenant_integrations add constraint tenant_integrations_provider_check
  check (provider = any (array['nuvemshop'::text, 'vtex'::text, 'shopify'::text, 'calendly'::text]));

alter table public.calendar_appointments drop constraint if exists calendar_appointments_source_check;
alter table public.calendar_appointments add constraint calendar_appointments_source_check
  check (source in ('ui','mcp','google_sync','public_page','calendly'));

alter table public.calendar_appointments add column if not exists external_ref text;

comment on column public.calendar_appointments.external_ref is
  'Identificador da reunião no sistema de origem quando ela nasceu fora do CRM. Para source=calendly, o URI do convidado (invitee) no Calendly. Único por organização entre as do mesmo source (migration 1261).';

create unique index if not exists calendar_appointments_external_ref_uniq
  on public.calendar_appointments (organization_id, source, external_ref)
  where external_ref is not null;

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
  and not exists(select 1 from public.contacts c where c.organization_id=a.organization_id and c.id=a.contact_id and c.is_anonymized);
revoke all on public.calendar_service_google_candidates from public,anon,authenticated;
grant select on public.calendar_service_google_candidates to service_role;
-- Reunião do Calendly não passa pela recusa de sobreposição: o horário já foi
-- decidido e confirmado lá, e recusar aqui faria a reunião sumir do CRM. As
-- OUTRAS marcações continuam enxergando a reunião do Calendly como ocupada (a
-- consulta abaixo não filtra a origem de quem já está na agenda).
create or replace function public.fn_agenda_sem_sobreposicao()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.owner_user_id is null or new.status not in ('pending', 'confirmed') or new.source = 'calendly' then
    return new;
  end if;

  if tg_op = 'UPDATE'
     and new.starts_at is not distinct from old.starts_at
     and new.ends_at is not distinct from old.ends_at
     and new.owner_user_id is not distinct from old.owner_user_id
     and new.organization_id is not distinct from old.organization_id
  then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('agenda_dono:' || new.organization_id::text || ':' || new.owner_user_id::text, 0));

  if exists (
    select 1 from public.calendar_appointments o
     where o.organization_id = new.organization_id
       and o.owner_user_id = new.owner_user_id
       and o.id <> new.id
       -- Participantes da MESMA turma (`service_occurrence_id`) são um só compromisso do profissional.
       and not (new.service_occurrence_id is not null
                and o.service_occurrence_id is not distinct from new.service_occurrence_id)
       and o.status in ('pending', 'confirmed')
       and o.starts_at < new.ends_at
       and o.ends_at > new.starts_at
  )
  then
    raise exception 'Horário indisponível: o responsável já tem um compromisso nesse período.' using errcode = '23P01';
  end if;

  return new;
end;
$$;

revoke execute on function public.fn_agenda_sem_sobreposicao() from public, anon, authenticated;

notify pgrst,'reload schema';
