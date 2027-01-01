-- manifest: o funil pode pedir que o negócio novo entre sem responsável (`crm_pipelines.settings.nasce_sem_responsavel`, desligado por padrão): `fn_crm_lead_nasce_na_carteira` deixa de dar o dono da carteira ao negócio que nasce nele
--
-- Parte da definição da 1322; a única diferença é a leitura da chave do funil.
--
-- - Só o NASCIMENTO: definir a carteira, assumir, distribuir e automação continuam dando dono.
-- - A carteira do contato não muda. Negócio que já chega com dono também não.
-- - O funil é lido por id + organization_id, e só quando há um dono de carteira a herdar.
-- - Só o booleano `true` liga; ausente, texto ou número é o comportamento de sempre.
-- - O gatilho `trg_crm_lead_nasce_na_carteira` não é recriado (nenhum lock em crm_leads).

-- A guarda e a função num comando só: sem a 1322 nada muda, mesmo com o psql seguindo depois do erro.
do $hb_1326$
begin
  if to_regprocedure('public.fn_pode_receber_atendimento(uuid,uuid)') is null
     or not exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'user_organizations'
          and column_name = 'recebe_atendimento'
     )
  then
    raise exception 'A migration 1326 depende da 1322 (recebe_atendimento): aplique a 1322 antes.';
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

  -- 1326: o funil pode pedir que o negócio novo entre sem responsável. Só chega aqui quem
  -- herdaria a carteira, então o caso comum não lê o funil. Só o booleano `true` liga.
  perform 1
    from public.crm_pipelines p
   where p.id = new.pipeline_id
     and p.organization_id = new.organization_id
     and p.settings -> 'nasce_sem_responsavel' = 'true'::jsonb;
  if found then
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
