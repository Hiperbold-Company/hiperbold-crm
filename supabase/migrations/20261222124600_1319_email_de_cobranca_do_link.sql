-- manifest: billing_links_de_pagamento.email_cobranca (o e-mail do cliente na Stripe, escolhido no link /pagar/<código>); fn_billing_link_de_pagamento_gerar ganha p_email, revogar apaga o e-mail, e fn_billing_link_de_pagamento_trocar_email troca sem gerar outro link
--
-- Antes, o customer da Stripe recebia sempre o e-mail do administrador mais antigo com acesso, e a empresa cujo
-- administrador ainda não aceitou o convite não conseguia pagar pelo link. Agora o admin da plataforma escolhe.
--
-- - Dado pessoal não fica em link morto: revogar e gerar outro apagam o e-mail da linha revogada.
-- - Aplicada ANTES do código novo: `p_email` tem default, então a chamada antiga de 3 nomeados continua valendo.
-- Idempotente: if not exists, drop function if exists, create or replace.

alter table public.billing_links_de_pagamento
  add column if not exists email_cobranca text
  constraint billing_links_de_pagamento_email_formato check (
    email_cobranca = lower(btrim(email_cobranca))
    and char_length(email_cobranca) <= 254
    and email_cobranca ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
  );

comment on column public.billing_links_de_pagamento.email_cobranca is
  '1319: e-mail do cadastro da empresa na Stripe, escolhido pelo admin da plataforma. Só no link vivo: revogar (ou gerar outro) apaga. Nulo = o do administrador mais antigo com acesso.';

-- A assinatura de 3 argumentos sai: com as duas, a chamada de 3 nomeados ficaria ambígua. O código antigo
-- segue funcionando pelo default de p_email.
drop function if exists public.fn_billing_link_de_pagamento_gerar(uuid, text, uuid);

create or replace function public.fn_billing_link_de_pagamento_gerar(
  p_org uuid,
  p_hash text,
  p_actor uuid,
  p_email text default null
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
  v_email text := lower(btrim(p_email));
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
  if v_email is not null and (v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' or char_length(v_email) > 254) then
    raise exception 'billing_email_invalido' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations o where o.id = p_org) then
    raise exception 'billing_organizacao_nao_encontrada' using errcode = 'P0002';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('billing_link_de_pagamento:' || p_org::text, 0));

  update public.billing_links_de_pagamento l
     set revogado_em = now(), revogado_por = p_actor, email_cobranca = null
   where l.organization_id = p_org and l.revogado_em is null;
  get diagnostics v_revogados = row_count;

  insert into public.billing_links_de_pagamento (organization_id, token_hash, criado_por, email_cobranca)
  values (p_org, p_hash, p_actor, v_email)
  returning billing_links_de_pagamento.id, billing_links_de_pagamento.created_at into v_id, v_criado;

  return query select v_id, v_criado, v_revogados;
end;
$$;

comment on function public.fn_billing_link_de_pagamento_gerar(uuid, text, uuid, text) is
  '1319: grava o hash do link de pagamento novo da organização, com o e-mail de cobrança (opcional), e revoga o vivo anterior apagando o e-mail dele, na mesma transação (advisory lock por organização). Devolve o id, a data e quantos foram revogados. Só o service_role.';

revoke execute on function public.fn_billing_link_de_pagamento_gerar(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.fn_billing_link_de_pagamento_gerar(uuid, text, uuid, text) to service_role;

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
     set revogado_em = now(), revogado_por = p_actor, email_cobranca = null
   where l.organization_id = p_org and l.revogado_em is null;
  get diagnostics v_revogados = row_count;
  return v_revogados;
end;
$$;

comment on function public.fn_billing_link_de_pagamento_revogar(uuid, uuid) is
  '1319: revoga o link de pagamento vivo da organização (marca revogado_em e apaga o e-mail de cobrança; a linha fica). Devolve quantos revogou (0 ou 1). Só o service_role.';

revoke execute on function public.fn_billing_link_de_pagamento_revogar(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_billing_link_de_pagamento_revogar(uuid, uuid) to service_role;

create or replace function public.fn_billing_link_de_pagamento_trocar_email(
  p_org uuid,
  p_email text
)
returns table (link_id uuid, mudou boolean)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(btrim(p_email));
  v_id uuid;
  v_atual text;
begin
  if p_org is null then
    raise exception 'billing_org_obrigatoria' using errcode = '22023';
  end if;
  if v_email is null or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' or char_length(v_email) > 254 then
    raise exception 'billing_email_invalido' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('billing_link_de_pagamento:' || p_org::text, 0));

  select l.id, l.email_cobranca into v_id, v_atual
    from public.billing_links_de_pagamento l
   where l.organization_id = p_org and l.revogado_em is null;
  -- Sem link vivo: nenhuma linha.
  if v_id is null then
    return;
  end if;
  if v_atual is distinct from v_email then
    update public.billing_links_de_pagamento l
       set email_cobranca = v_email
     where l.id = v_id and l.organization_id = p_org;
    return query select v_id, true;
  else
    return query select v_id, false;
  end if;
end;
$$;

comment on function public.fn_billing_link_de_pagamento_trocar_email(uuid, text) is
  '1319: troca o e-mail de cobrança do link de pagamento vivo da organização, sem gerar outro link. Devolve o id do link e se mudou; nenhuma linha quando não há link vivo. Só o service_role.';

revoke execute on function public.fn_billing_link_de_pagamento_trocar_email(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_billing_link_de_pagamento_trocar_email(uuid, text) to service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'agent_worker') then
    execute 'revoke execute on function public.fn_billing_link_de_pagamento_gerar(uuid, text, uuid, text), public.fn_billing_link_de_pagamento_revogar(uuid, uuid), public.fn_billing_link_de_pagamento_trocar_email(uuid, text) from agent_worker';
  end if;
end
$$;

notify pgrst, 'reload schema';
