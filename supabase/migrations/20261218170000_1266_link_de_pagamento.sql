-- manifest: billing_links_de_pagamento (link fixo /pagar/<código> por empresa, só o hash SHA-256 do código) e as funções fn_billing_link_de_pagamento_gerar/_revogar; quem paga pelo link não precisa de login no CRM
--
-- Decisão do dono do produto (18/12/2026): quem usa o CRM é a secretária ou o atendente, e o "Assinar"
-- de Meu plano exige o login do admin. O admin da plataforma gera, na aba Plano da empresa, um endereço
-- fixo do CRM; quem abre vai ao checkout criado NA HORA (o da Stripe vence) com a organização do link.
--
-- - O código é aleatório (256 bits) e só aparece uma vez, na tela de quem gerou. Aqui fica só o hash
--   SHA-256 em hex (doutrina de bearer: plaintext nunca no banco).
-- - Um link vivo por empresa (índice único parcial). Gerar outro revoga o anterior na MESMA transação;
--   revogar só marca revogado_em (a linha fica, com quem e quando).
-- - Deny-all, como billing_stripe_clientes: RLS ligada, nenhuma policy, nada para anon/authenticated,
--   service_role só SELECT (a página pública resolve o hash pelo servidor). Escrita só pelas funções.
-- Idempotente: if not exists, create or replace, drop policy/trigger antes.

create table if not exists public.billing_links_de_pagamento (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  token_hash text not null,
  criado_por uuid not null,
  created_at timestamptz not null default now(),
  revogado_em timestamptz,
  revogado_por uuid,
  constraint billing_links_de_pagamento_hash_formato check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint billing_links_de_pagamento_hash_unique unique (token_hash)
);

create unique index if not exists billing_links_de_pagamento_um_vivo_por_org
  on public.billing_links_de_pagamento (organization_id)
  where revogado_em is null;

comment on table public.billing_links_de_pagamento is
  '1266: link fixo de pagamento da empresa (/pagar/<código>), gerado pelo admin da plataforma na aba Plano. Guarda só o hash SHA-256 (hex) do código, que aparece uma vez na tela. Um vivo por empresa; gerar outro revoga o anterior. Deny-all: escrita só por fn_billing_link_de_pagamento_gerar/_revogar, leitura só pelo service_role.';

alter table public.billing_links_de_pagamento enable row level security;
revoke all on public.billing_links_de_pagamento from anon, authenticated, service_role;
grant select on public.billing_links_de_pagamento to service_role;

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

comment on function public.fn_billing_link_de_pagamento_gerar(uuid, text, uuid) is
  '1266: grava o hash do link de pagamento novo da organização e revoga o vivo anterior, na mesma transação (advisory lock por organização). Devolve o id, a data e quantos foram revogados. Só o service_role.';

revoke execute on function public.fn_billing_link_de_pagamento_gerar(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.fn_billing_link_de_pagamento_gerar(uuid, text, uuid) to service_role;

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

comment on function public.fn_billing_link_de_pagamento_revogar(uuid, uuid) is
  '1266: revoga o link de pagamento vivo da organização (marca revogado_em; a linha fica). Devolve quantos revogou (0 ou 1). Só o service_role.';

revoke execute on function public.fn_billing_link_de_pagamento_revogar(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_billing_link_de_pagamento_revogar(uuid, uuid) to service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'agent_worker') then
    execute 'revoke all on public.billing_links_de_pagamento from agent_worker';
    execute 'revoke execute on function public.fn_billing_link_de_pagamento_gerar(uuid, text, uuid), public.fn_billing_link_de_pagamento_revogar(uuid, uuid) from agent_worker';
  end if;
end
$$;
