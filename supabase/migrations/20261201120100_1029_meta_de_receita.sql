-- manifest: Meta de receita em R$: crm_metas ganha o indicador receita_ganha com alvo_cents (bigint) + currency (alvo vira nullable, constraint por indicador) e nasce fn_receita_ganha_mensal (invoker), a série mensal de receita ganha (12 meses, zeros onde não houve venda, com a meta do mês) para Faturamento e Métricas.

-- ---- meta de receita em dinheiro + série mensal de receita ganha (migration 1029) ----
-- A meta passa a poder ser em R$: o indicador `receita_ganha` guarda o alvo em CENTAVOS
-- (`alvo_cents`) + moeda ISO-4217 (`currency`), e a quantidade (`alvo`) fica só para
-- `vendas_ganhas`. `alvo` deixa de ser NOT NULL; a constraint nova obriga o par certo por
-- indicador (nunca os dois, nunca nenhum).
alter table public.crm_metas add column if not exists alvo_cents bigint;
alter table public.crm_metas add column if not exists currency text;
alter table public.crm_metas alter column alvo drop not null;

alter table public.crm_metas drop constraint if exists crm_metas_indicador_conhecido;
alter table public.crm_metas add constraint crm_metas_indicador_conhecido
  check (indicador in ('vendas_ganhas', 'receita_ganha'));

alter table public.crm_metas drop constraint if exists crm_metas_alvo_positivo;
alter table public.crm_metas drop constraint if exists crm_metas_alvo_por_indicador;
alter table public.crm_metas add constraint crm_metas_alvo_por_indicador
  check (
    (indicador = 'vendas_ganhas' and alvo is not null and alvo > 0 and alvo_cents is null)
    or (indicador = 'receita_ganha' and alvo_cents is not null and alvo_cents > 0 and alvo is null)
  );

alter table public.crm_metas drop constraint if exists crm_metas_currency_iso;
alter table public.crm_metas add constraint crm_metas_currency_iso
  check (currency is null or currency ~ '^[A-Z]{3}$');

comment on column public.crm_metas.alvo_cents is
  'Alvo em CENTAVOS da moeda `currency` — só para indicador receita_ganha (a receita de negócios ganhos no mês). Nulo em vendas_ganhas, que usa `alvo` (quantidade).';
comment on column public.crm_metas.currency is
  'Moeda ISO-4217 do `alvo_cents` (a da organização no momento em que a meta foi gravada). Nula em vendas_ganhas.';

-- A série mensal de RECEITA GANHA: soma de `crm_leads.value_cents` dos negócios
-- `won` com `closed_at` dentro do mês (calendário do fuso `p_tz`), na moeda da
-- organização — a mesma régua de "vendido único" de lib/metrics/valores-do-periodo.ts
-- (recorrência não entra: são parcelas separadas, e somá-las é o defeito que aquela
-- régua evita). Devolve SEMPRE `p_meses` linhas (zero onde não houve venda), do mais
-- antigo ao mês de `p_mes_fim`. `meta_cents` é a meta da EMPRESA do mês; com recorte
-- de funil/responsável sai nula (comparar a receita de um funil com a meta da empresa
-- inteira seria mentira). INVOKER: a RLS continua decidindo o que cada pessoa vê.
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
   order by m.mes
$fn$;

revoke execute on function public.fn_receita_ganha_mensal(uuid, date, int, text, uuid, uuid) from public, anon;
grant  execute on function public.fn_receita_ganha_mensal(uuid, date, int, text, uuid, uuid) to authenticated, service_role;
