\set ON_ERROR_STOP on
-- SÓ PARA EMERGÊNCIA. Desfaz a 1319. Nunca executado: testar numa cópia antes.
-- Ordem: PRIMEIRO volte o código (o novo manda p_email e lê email_cobranca), depois rode este arquivo.
-- APAGA os e-mails de cobrança escolhidos nos links vivos; os links continuam valendo e voltam a usar o e-mail do
-- administrador mais antigo com acesso.
begin;
set local lock_timeout = '3s';
drop function if exists public.fn_billing_link_de_pagamento_trocar_email(uuid, text);
drop function if exists public.fn_billing_link_de_pagamento_gerar(uuid, text, uuid, text);

create or replace function public.fn_billing_link_de_pagamento_gerar(
  p_org uuid,
  p_hash text,
  p_actor uuid
)
returns table (link_id uuid, link_criado_em timestamptz, revogados integer)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_revogados integer;
  v_id uuid;
  v_criado timestamptz;
begin
  if p_org is null then
    raise exception 'billing_org_obrigatoria' using errcode = '22023';
  end if;
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'billing_hash_invalido' using errcode = '22023';
  end if;
  if p_actor is null then
    raise exception 'billing_ator_obrigatorio' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations o where o.id = p_org) then
    raise exception 'billing_organizacao_nao_encontrada' using errcode = 'P0002';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('billing_link_de_pagamento:' || p_org::text, 0));

  update public.billing_links_de_pagamento l
     set revogado_em = now(), revogado_por = p_actor
   where l.organization_id = p_org and l.revogado_em is null;
  get diagnostics v_revogados = row_count;

  insert into public.billing_links_de_pagamento (organization_id, token_hash, criado_por)
  values (p_org, p_hash, p_actor)
  returning billing_links_de_pagamento.id, billing_links_de_pagamento.created_at into v_id, v_criado;

  return query select v_id, v_criado, v_revogados;
end;
$$;

revoke execute on function public.fn_billing_link_de_pagamento_gerar(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.fn_billing_link_de_pagamento_gerar(uuid, text, uuid) to service_role;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'agent_worker') then
    execute 'revoke execute on function public.fn_billing_link_de_pagamento_gerar(uuid, text, uuid) from agent_worker';
  end if;
end
$$;

create or replace function public.fn_billing_link_de_pagamento_revogar(
  p_org uuid,
  p_actor uuid
)
returns integer
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_revogados integer;
begin
  if p_org is null then
    raise exception 'billing_org_obrigatoria' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('billing_link_de_pagamento:' || p_org::text, 0));
  update public.billing_links_de_pagamento l
     set revogado_em = now(), revogado_por = p_actor
   where l.organization_id = p_org and l.revogado_em is null;
  get diagnostics v_revogados = row_count;
  return v_revogados;
end;
$$;

alter table public.billing_links_de_pagamento drop column if exists email_cobranca;
notify pgrst, 'reload schema';
commit;
