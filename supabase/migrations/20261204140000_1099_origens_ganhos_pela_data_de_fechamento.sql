-- manifest: **Origens do Desempenho: ganhos e perdidos pela data de fechamento.** `fn_desempenho_origens` passa a contar Ganhos, Perdidos e Valor ganho pelos negócios `won`/`lost` com `closed_at` no período (mesmos filtros de funil e atendente), mesmo quando foram criados antes; `total` (Negócios criados), abertos e a origem rastreada seguem por `created_at`. A taxa de ganho segue ganhos ÷ criados (0 quando a origem não tem negócio criado no período). Mesma assinatura; reaplicável.

-- ---- origens: ganhos pela data de fechamento (migration 1099) ----
--
-- Defeito medido em produção (CBEXS, funil de 2027, 90 dias): 13 negócios ganhos, todos
-- fechados no período, mas o cartão "Ganhos" mostrava 7, porque a conta só olhava os negócios
-- CRIADOS no período e 6 dos ganhos tinham sido importados do Kommo antes dele. Decisão do dono
-- do produto: ganho e perda contam pelo fechamento (`closed_at`), como a aba Negócios já faz
-- (`fn_desempenho_negocios`, fatos 'ganhos' e 'perdidos').
--
--   * `total`, `abertos` e a origem rastreada: criados no período (`created_at`).
--   * `ganhos` e `valor_ganho_cents`: status 'won' e `closed_at` no período.
--   * `perdidos`: status 'lost' e `closed_at` no período, sem a transferência entre funis
--     (`moved_to_another_pipeline` não é perda comercial, 0266).
--   * `taxa_de_ganho` = ganhos ÷ criados; 0 quando a origem não tem criado no período.
-- Janela semiaberta [p_from, p_to). Mesma assinatura e mesmos grants da 0981.

create or replace function public.fn_desempenho_origens(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_pipeline uuid default null,
  p_owner uuid default null
) returns jsonb
language sql stable
security invoker
set search_path = public
as $$
  with
  escopo as (
    select l.status, l.value_cents, l.currency, l.lost_reason,
           (l.created_at >= p_from and l.created_at < p_to) as criado,
           (l.status = 'won' and l.closed_at >= p_from and l.closed_at < p_to) as ganho_no_periodo,
           (l.status = 'lost' and coalesce(l.lost_reason, '') <> 'moved_to_another_pipeline'
              and l.closed_at >= p_from and l.closed_at < p_to) as perdido_no_periodo,
           nullif(lower(btrim(l.custom_fields->>'utm_source')), '') as src,
           nullif(lower(btrim(l.custom_fields->>'utm_medium')), '') as med,
           nullif(lower(btrim(l.custom_fields->>'utm_campaign')), '') as camp
    from public.crm_leads l
    where l.organization_id = p_org
      and (p_pipeline is null or l.pipeline_id = p_pipeline)
      and (p_owner is null or l.owner_user_id = p_owner)
      and ((l.created_at >= p_from and l.created_at < p_to)
        or (l.status in ('won', 'lost') and l.closed_at >= p_from and l.closed_at < p_to))
  ),
  moeda as (
    select coalesce((
      select e.currency from escopo e
      where e.value_cents is not null and e.currency is not null
      group by e.currency order by count(*) desc, e.currency limit 1
    ), 'BRL') as currency
  ),
  base as (
    select e.src, e.med, e.camp, e.criado, e.ganho_no_periodo, e.perdido_no_periodo,
           (e.criado and e.status = 'open') as aberto,
           case when e.currency = m.currency then coalesce(e.value_cents, 0) else 0 end as valor
    from escopo e cross join moeda m
  ),
  linhas as (
    select 'source'::text as dim, src as chave, criado, ganho_no_periodo, perdido_no_periodo, aberto, valor from base
    union all select 'medium', med, criado, ganho_no_periodo, perdido_no_periodo, aberto, valor from base
    union all select 'campaign', camp, criado, ganho_no_periodo, perdido_no_periodo, aberto, valor from base
  ),
  agg as (
    select dim, chave,
           count(*) filter (where criado) as total,
           count(*) filter (where ganho_no_periodo) as ganhos,
           count(*) filter (where perdido_no_periodo) as perdidos,
           count(*) filter (where aberto) as abertos,
           coalesce(sum(valor) filter (where ganho_no_periodo), 0) as valor_ganho
    from linhas
    group by dim, chave
  ),
  ordenado as (
    select a.*, row_number() over (partition by a.dim order by a.total desc, a.ganhos desc, a.chave nulls last) as rn
    from agg a
  )
  select jsonb_build_object(
    'moeda', (select currency from moeda),
    'total', (select count(*) from escopo where criado),
    'limite', 50,
    'por_source', coalesce((select jsonb_agg(jsonb_build_object(
        'chave', o.chave, 'total', o.total, 'ganhos', o.ganhos, 'perdidos', o.perdidos,
        'abertos', o.abertos, 'valor_ganho_cents', o.valor_ganho,
        'taxa_de_ganho', case when o.total > 0 then round(o.ganhos::numeric / o.total, 4) else 0 end
      ) order by o.rn) from ordenado o where o.dim = 'source' and o.rn <= 50), '[]'::jsonb),
    'por_medium', coalesce((select jsonb_agg(jsonb_build_object(
        'chave', o.chave, 'total', o.total, 'ganhos', o.ganhos, 'perdidos', o.perdidos,
        'abertos', o.abertos, 'valor_ganho_cents', o.valor_ganho,
        'taxa_de_ganho', case when o.total > 0 then round(o.ganhos::numeric / o.total, 4) else 0 end
      ) order by o.rn) from ordenado o where o.dim = 'medium' and o.rn <= 50), '[]'::jsonb),
    'por_campaign', coalesce((select jsonb_agg(jsonb_build_object(
        'chave', o.chave, 'total', o.total, 'ganhos', o.ganhos, 'perdidos', o.perdidos,
        'abertos', o.abertos, 'valor_ganho_cents', o.valor_ganho,
        'taxa_de_ganho', case when o.total > 0 then round(o.ganhos::numeric / o.total, 4) else 0 end
      ) order by o.rn) from ordenado o where o.dim = 'campaign' and o.rn <= 50), '[]'::jsonb),
    'cortado', jsonb_build_object(
      'source', (select count(*) > 50 from agg where dim = 'source'),
      'medium', (select count(*) > 50 from agg where dim = 'medium'),
      'campaign', (select count(*) > 50 from agg where dim = 'campaign')
    )
  );
$$;

revoke execute on function public.fn_desempenho_origens(uuid, timestamptz, timestamptz, uuid, uuid) from public, anon;
grant execute on function public.fn_desempenho_origens(uuid, timestamptz, timestamptz, uuid, uuid) to authenticated, service_role;

comment on function public.fn_desempenho_origens(uuid, timestamptz, timestamptz, uuid, uuid) is
  'Migrations 0981 e 1099: negócios criados no período por utm_source, utm_medium e utm_campaign (custom_fields); ganhos, perdidos e valor ganho pela data de fechamento (closed_at) no período. SECURITY INVOKER: a RLS de crm_leads escopa o atendente.';

notify pgrst, 'reload schema';
