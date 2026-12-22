-- manifest: View crm_ganhos, a leitura única do que foi ganho (negócio Ganho sem venda registrada, pela data do fechamento, mais cada venda registrada, pela data dela), e a receita ganha por mês passa a ler dela; empresa sem venda registrada recebe os mesmos números.
--
-- Uma linha por GANHO, com os nomes de coluna de crm_leads para as leituras trocarem só a tabela:
--  a) negócio Ganho SEM venda registrada: o próprio negócio, na data do fechamento (como sempre foi);
--  b) cada venda registrada, em qualquer etapa do negócio: closed_at é o dia da venda e o dono é o da
--     VENDA (quem tinha o negócio quando ela foi registrada), não o de hoje;
--  c) negócio Ganho COM venda e COM mensalidade: só a mensalidade, na data do fechamento. O valor
--     único dele já entrou por (b). conta_venda = falso: não é mais uma venda.
-- `status` é o do GANHO (sempre 'won'); o do negócio está em `status_do_negocio`.
-- security_invoker: a RLS de crm_leads e de crm_lead_vendas escopa quem lê. Idempotente.

create or replace view public.crm_ganhos with (security_invoker = true) as
select l.id, l.id as lead_id, null::uuid as venda_id, l.organization_id,
       'won'::text as status, l.status as status_do_negocio,
       l.title, l.pipeline_id, l.stage_id, l.contact_id, l.owner_user_id,
       l.value_cents, l.currency, l.recurring_value_cents, l.recurring_period, l.recurring_months,
       l.closed_at, l.updated_at, true as conta_venda, public.tags_efetivas(l) as tags_efetivas
  from public.crm_leads l
 where l.status = 'won' and not l.valor_pelas_vendas
union all
select v.id, l.id, v.id, l.organization_id,
       'won'::text, l.status,
       l.title, l.pipeline_id, l.stage_id, l.contact_id, v.owner_user_id,
       v.valor_cents, l.currency, null, null, null,
       v.vendida_em, l.updated_at, true, public.tags_efetivas(l)
  from public.crm_lead_vendas v
  join public.crm_leads l on l.id = v.lead_id and l.organization_id = v.organization_id
union all
select l.id, l.id, null::uuid, l.organization_id,
       'won'::text, l.status,
       l.title, l.pipeline_id, l.stage_id, l.contact_id, l.owner_user_id,
       null, l.currency, l.recurring_value_cents, l.recurring_period, l.recurring_months,
       l.closed_at, l.updated_at, false, public.tags_efetivas(l)
  from public.crm_leads l
 where l.status = 'won' and l.valor_pelas_vendas and l.recurring_value_cents is not null;

revoke all on public.crm_ganhos from public, anon, authenticated;
grant select on public.crm_ganhos to authenticated, service_role;

comment on view public.crm_ganhos is
  'Um ganho por linha: negócio Ganho sem venda registrada (closed_at do negócio) + cada venda registrada (closed_at = dia da venda, owner_user_id = dono da venda) + a mensalidade do Ganho que tem vendas (conta_venda falso). Fonte única de meta, receita e desempenho (1306).';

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
      from public.crm_ganhos l
      cross join org
     where l.organization_id = p_org
       and l.conta_venda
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

notify pgrst, 'reload schema';
