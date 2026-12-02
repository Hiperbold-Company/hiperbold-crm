-- manifest: Meta de vendas por vendedor: crm_metas ganha o dono opcional vendedor_id (FK auth.users), a meta da empresa passa a ser pipeline_id e vendedor_id nulos (índice único refeito + índice único por vendedor e mês), dono e funil nunca juntos, a leitura da meta de um vendedor fica com ele e com quem tem visão total, e fn_receita_ganha_mensal lê só a meta da empresa.

-- ---- meta por vendedor: dono, unicidade e visibilidade de crm_metas (migration 1052, parte da tabela) ----
-- Fica DEPOIS dos blocos da 0756 (que cria crm_metas) e da 1029: na instalação nova a
-- tabela ainda não existe antes da VARREDURA anon. A função desta migration fica lá.
--
-- `vendedor_id` nulo + `pipeline_id` nulo = meta da EMPRESA; `vendedor_id` preenchido =
-- meta daquele VENDEDOR (o mesmo nome de coluna do repositório oficial). Dono e funil não
-- se combinam: "a meta do vendedor naquele funil" seria ambígua e a tela não oferece.
alter table public.crm_metas
  add column if not exists vendedor_id uuid references auth.users (id) on delete cascade;

alter table public.crm_metas drop constraint if exists crm_metas_dono_ou_funil;
alter table public.crm_metas add constraint crm_metas_dono_ou_funil
  check (vendedor_id is null or pipeline_id is null);

-- O índice da EMPRESA era `where pipeline_id is null`; a meta do vendedor também tem
-- `pipeline_id` nulo e colidiria com a da empresa. Refeito com `and vendedor_id is null`,
-- e o do vendedor é o par dele: uma meta por vendedor, mês e indicador.
drop index if exists public.crm_metas_uma_por_empresa_periodo_idx;
create unique index if not exists crm_metas_uma_por_empresa_periodo_idx
  on public.crm_metas (organization_id, periodo, indicador)
  where pipeline_id is null and vendedor_id is null;

create unique index if not exists crm_metas_uma_por_vendedor_periodo_idx
  on public.crm_metas (organization_id, periodo, indicador, vendedor_id)
  where vendedor_id is not null;

-- Leitura: a meta da empresa (e a de funil) continua para todo membro; a de um vendedor
-- só para ele mesmo e para quem tem visão total da organização (viewer, manager, admin —
-- a mesma régua de `crm_leads_select`), além do admin da plataforma. A escrita não muda
-- (manager+, policies insert/update da 0756).
drop policy if exists crm_metas_select on public.crm_metas;
create policy crm_metas_select on public.crm_metas
  for select using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and (
        vendedor_id is null
        or vendedor_id = (select auth.uid())
        or organization_id in (select public.fn_orgs_com_visao_total())
      )
    )
  );

-- Escrita: o dono da meta tem de ser MEMBRO ATIVO da organização e não ser viewer. A regra
-- já valia na Server Action definirMetaMensal; aqui vai para o banco, porque a REST direta
-- deixaria um manager gravar o id de qualquer usuário (outra organização, revogado, leitor).
-- A subconsulta em user_organizations roda sob a RLS de quem grava: manager+ lê o roster
-- inteiro da organização (user_orgs_select, migration 0044), então o caso legítimo passa.
-- O `using` do update não muda: só a linha NOVA precisa de dono válido.
drop policy if exists crm_metas_insert on public.crm_metas;
create policy crm_metas_insert on public.crm_metas
  for insert with check (
    (
      (select public.fn_is_platform_admin_full())
      or ((organization_id in (select public.fn_user_org_ids()))
          and public.fn_role_at_least(organization_id, 'manager'))
    )
    and (
      vendedor_id is null
      or exists (
        select 1 from public.user_organizations uo
         where uo.organization_id = crm_metas.organization_id
           and uo.user_id = crm_metas.vendedor_id
           and uo.revoked_at is null
           and uo.role <> 'viewer'
      )
    )
  );

drop policy if exists crm_metas_write on public.crm_metas;
create policy crm_metas_write on public.crm_metas
  for update using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    (
      (select public.fn_is_platform_admin_full())
      or ((organization_id in (select public.fn_user_org_ids()))
          and public.fn_role_at_least(organization_id, 'manager'))
    )
    and (
      vendedor_id is null
      or exists (
        select 1 from public.user_organizations uo
         where uo.organization_id = crm_metas.organization_id
           and uo.user_id = crm_metas.vendedor_id
           and uo.revoked_at is null
           and uo.role <> 'viewer'
      )
    )
  );

comment on column public.crm_metas.vendedor_id is
  'Dono da meta individual (migration 1052). Nulo + pipeline_id nulo = meta da EMPRESA; preenchido = meta do VENDEDOR (só membro ativo com papel agent+, cobrado pela Server Action definirMetaMensal). Dono e funil não se combinam (crm_metas_dono_ou_funil).';

comment on table public.crm_metas is
  'Meta mensal da organização por indicador. `pipeline_id` e `vendedor_id` nulos = meta da EMPRESA; `vendedor_id` preenchido = meta do vendedor; `pipeline_id` preenchido = meta do funil. Leitura: empresa/funil para todo membro, vendedor para ele e para quem tem visão total; escrita manager+ (Server Action definirMetaMensal, com auditoria).';

-- ---- meta por vendedor: fn_receita_ganha_mensal lê só a meta da empresa (migration 1052) ----
-- A série mensal da 1029 casava a meta do mês por `pipeline_id is null`; com metas de
-- vendedor no mesmo mês o join devolveria uma linha por meta e duplicaria o mês. Agora
-- casa só a meta da EMPRESA (`vendedor_id is null`). Corpo igual ao da 1029 no resto.
create or replace function public.fn_receita_ganha_mensal(
  p_org uuid,
  p_mes_fim date,
  p_meses int default 12,
  p_tz text default 'America/Sao_Paulo',
  p_pipeline uuid default null,
  p_owner uuid default null
)
returns table (mes date, receita_cents bigint, meta_cents bigint, currency text)
language sql
stable
set search_path = public
as $fn$
  with org as (
    select coalesce(nullif(o.currency, ''), 'BRL') as moeda
      from public.organizations o
     where o.id = p_org
  ),
  meses as (
    select (date_trunc('month', p_mes_fim::timestamp)
            - make_interval(months => g.i))::date as mes
      from generate_series(0, greatest(1, least(p_meses, 36)) - 1) as g(i)
  ),
  ganhos as (
    select date_trunc('month', l.closed_at at time zone p_tz)::date as mes,
           sum(l.value_cents) as cents
      from public.crm_leads l
      cross join org
     where l.organization_id = p_org
       and l.status = 'won'
       and l.closed_at is not null
       and l.closed_at >= ((select min(mes) from meses)::timestamp at time zone p_tz)
       and l.closed_at <  (((select max(mes) from meses) + interval '1 month')::timestamp at time zone p_tz)
       and coalesce(l.currency, org.moeda) = org.moeda
       and (p_pipeline is null or l.pipeline_id = p_pipeline)
       and (p_owner is null or l.owner_user_id = p_owner)
     group by 1
  )
  select m.mes,
         coalesce(g.cents, 0)::bigint as receita_cents,
         case when p_pipeline is null and p_owner is null then mt.alvo_cents end as meta_cents,
         org.moeda as currency
    from meses m
    cross join org
    left join ganhos g on g.mes = m.mes
    left join public.crm_metas mt
      on mt.organization_id = p_org
     and mt.periodo = m.mes
     and mt.indicador = 'receita_ganha'
     and mt.pipeline_id is null
     and mt.vendedor_id is null
   order by m.mes
$fn$;

revoke execute on function public.fn_receita_ganha_mensal(uuid, date, int, text, uuid, uuid) from public, anon;
grant  execute on function public.fn_receita_ganha_mensal(uuid, date, int, text, uuid, uuid) to authenticated, service_role;
