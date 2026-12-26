-- manifest: **A demanda ligada a uma tarefa é da própria empresa.** O gatilho de vínculos de `crm_tasks` já conferia negócio, contato, responsável, série e acompanhamento; faltava `demanda_id`. Tarefa criada ou alterada com a demanda de outra empresa passa a ser recusada.
--
-- Adaptação da migration 9796 do oficial: no nosso esquema os outros vínculos já são conferidos.
-- PODE SER APLICADA COM O CÓDIGO ANTERIOR (2.35.5) NO AR. Nenhuma linha existente é alterada.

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
revoke execute on function public.fn_crm_tasks_vinculos_da_organizacao() from public, anon, authenticated, service_role;

do $hb_1318_vinculos$
begin
  perform set_config('lock_timeout', '3s', true);
  create or replace trigger trg_crm_tasks_vinculos_da_organizacao
    before insert or update of lead_id, contact_id, assigned_to, organization_id, recurrence_source_id, followup_enrollment_id, demanda_id on public.crm_tasks
    for each row execute function public.fn_crm_tasks_vinculos_da_organizacao();
end
$hb_1318_vinculos$;

notify pgrst, 'reload schema';
