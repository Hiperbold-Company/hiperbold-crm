-- manifest: aba Origens do Desempenho conta pelo último toque: fn_desempenho_origens lê source_metadata.ultimo_toque (gravado no recadastro) quando ele traz UTM, e cai nos custom_fields utm_* do negócio (primeiro toque) quando não traz; mesma assinatura, mesmos grants
--
-- Decisão do dono do produto (18/12/2026): quem se cadastra de novo guarda o primeiro toque
-- (custom_fields utm_* e as chaves planas do source_metadata, nunca reescritos) e o último
-- (`source_metadata.ultimo_toque`, objeto trocado inteiro a cada recadastro com dado de origem;
-- ver lib/leads/ultimo-toque.ts). As métricas de origem passam a atribuir o negócio ao ÚLTIMO
-- toque. Sem `ultimo_toque` (todo negócio que nunca foi recadastrado), a conta é a de antes.
--
-- Idempotente: create or replace com a mesma assinatura; os grants são reafirmados.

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
           nullif(lower(btrim(t.utm->>'utm_source')), '') as src,
           nullif(lower(btrim(t.utm->>'utm_medium')), '') as med,
           nullif(lower(btrim(t.utm->>'utm_campaign')), '') as camp
    from public.crm_leads l
    -- O ÚLTIMO TOQUE (migration 1262): o retrato inteiro do último recadastro quando ele traz
    -- alguma UTM; senão os campos do negócio (o primeiro toque). Nunca chave a chave: misturar o
    -- utm_source de um envio com o utm_campaign de outro inventaria uma origem.
    cross join lateral (
      select case
               when (l.source_metadata->'ultimo_toque')
                    ?| array['utm_source','utm_medium','utm_campaign','utm_content','utm_term']
               then l.source_metadata->'ultimo_toque'
               else l.custom_fields
             end as utm
    ) t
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
  'Migrations 0981, 1099 e 1262: negócios criados no período por utm_source, utm_medium e utm_campaign do ÚLTIMO toque (source_metadata.ultimo_toque quando traz UTM; senão custom_fields, o primeiro toque); ganhos, perdidos e valor ganho pela data de fechamento (closed_at) no período. SECURITY INVOKER: a RLS de crm_leads escopa o atendente.';
