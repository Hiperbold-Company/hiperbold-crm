\set ON_ERROR_STOP on
-- Desfaz a 1326: volta a função da 1322. A opção gravada no funil fica sem efeito (não é apagada).
-- Se também for desfazer a 1322, rode este ANTES do desfazer-1322.sql.
begin;

do $hb_1326$
begin
  if to_regprocedure('public.fn_pode_receber_atendimento(uuid,uuid)') is null
     or not exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'user_organizations'
          and column_name = 'recebe_atendimento'
     )
  then
    raise exception 'A função que volta depende da 1322 (recebe_atendimento): rode este arquivo antes do desfazer-1322.sql.';
  end if;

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
revoke execute on function public.fn_crm_lead_nasce_na_carteira() from public, anon, authenticated;
end
$hb_1326$;

commit;
