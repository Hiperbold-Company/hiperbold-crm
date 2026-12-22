-- manifest: Desempenho, aba Negócios, conta a venda registrada: ganhos passam a ser os negócios Ganhos sem venda registrada mais cada venda, pela data dela; perdido, aberto e carteira com venda registrada contam o negócio sem repetir o valor já vendido. Mesma assinatura e mesmos grants.
--
-- Parte da definição da 1180. Empresa sem venda registrada recebe o mesmo resultado, número a número
-- (provado em tests/invariants/vendas-do-negocio.test.ts, contra o corpo antigo). Idempotente.
--
-- Por atendente: criado, perdido, aberto e movimentação seguem o dono do NEGÓCIO; o ganho que vem de uma
-- venda segue o dono da VENDA (1305). Assim o filtro por dono não a perde nem a conta duas vezes quando
-- o negócio troca de mãos.

create or replace function public.fn_desempenho_negocios(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_pipeline uuid default null,
  p_owner uuid default null,
  p_tag text default null
) returns jsonb
language sql stable
security invoker
set search_path = public
as $$
  with
  cfg as (
    select coalesce(
      (select o.timezone from public.organizations o
        where o.id = p_org
          and exists (select 1 from pg_timezone_names z where z.name = o.timezone)),
      'America/Sao_Paulo'
    ) as tz
  ),
  alvo as (
    -- A régua da tag: left(lower(btrim(...)), 40), a MESMA de tags_efetivas e
    -- de normalizarTag (TS). Vazia ou só espaço = sem filtro.
    select nullif(left(lower(btrim(coalesce(p_tag, ''))), 40), '') as tag
  ),
  base as (
    select l.id, l.status, l.value_cents, l.currency, l.owner_user_id, l.created_at,
           l.closed_at, l.stage_id, l.pipeline_id, l.lost_reason, l.valor_pelas_vendas,
           -- 1180: as etiquetas EFETIVAS do negócio = as do negócio somadas às do
           -- contato dele (mesma organização). Grafia crua, para o rótulo da
           -- opção; a régua de comparação é aplicada abaixo.
           coalesce(l.tags, '{}'::text[]) || coalesce(c.tags, '{}'::text[]) as tags,
           (p_owner is null or l.owner_user_id is not distinct from p_owner) as do_dono
    from public.crm_leads l
    left join public.contacts c
      on c.id = l.contact_id and c.organization_id = l.organization_id
    where l.organization_id = p_org
      and (p_pipeline is null or l.pipeline_id = p_pipeline)
      and (p_owner is null or l.owner_user_id = p_owner
           -- 1307: o negócio que já mudou de dono entra só pelas vendas deste atendente.
           or (l.valor_pelas_vendas and exists (
                 select 1 from public.crm_lead_vendas v
                  where v.lead_id = l.id and v.organization_id = p_org and v.owner_user_id = p_owner)))
  ),
  recorte as (
    select b.id, b.status, b.value_cents, b.currency, b.owner_user_id, b.created_at,
           b.closed_at, b.stage_id, b.pipeline_id, b.lost_reason, b.valor_pelas_vendas, b.do_dono
    from base b cross join alvo
    where alvo.tag is null
       or exists (select 1 from unnest(b.tags) t where left(lower(btrim(t)), 40) = alvo.tag)
  ),
  escopo as (
    select * from recorte r where r.do_dono
  ),
  -- 1307: cada venda registrada do recorte, pela data e pelo dono DELA. A moeda é a do negócio.
  vendas as (
    select v.lead_id, v.vendida_em, v.valor_cents, e.currency, v.owner_user_id
    from public.crm_lead_vendas v
    join recorte e on e.id = v.lead_id
    where v.organization_id = p_org
      and (p_owner is null or v.owner_user_id = p_owner)
      and v.vendida_em >= p_from and v.vendida_em < p_to
  ),
  opcoes_de_tag as (
    -- As tags em uso nos negócios do recorte de funil e atendente (sem o
    -- filtro de tag, para a lista não encolher ao escolher uma), já sob a RLS.
    select left(lower(btrim(t)), 40) as chave, min(btrim(t) collate "C") as rotulo, count(distinct b.id) as q
    from base b cross join lateral unnest(b.tags) t
    where btrim(t) <> ''
    group by 1
    order by count(distinct b.id) desc, 1
    limit 200
  ),
  moeda as (
    select coalesce((
      select e.currency from recorte e
      where e.value_cents is not null and e.currency is not null
        and ((e.do_dono and ((e.created_at >= p_from and e.created_at < p_to)
          or (e.closed_at >= p_from and e.closed_at < p_to)
          or e.status = 'open'))
          or (e.valor_pelas_vendas and exists (select 1 from vendas v where v.lead_id = e.id)))
      group by e.currency
      order by count(*) desc, e.currency
      limit 1
    ), 'BRL') as currency
  ),
  fatos as (
    select 'criados'::text as tipo, e.created_at as instante, e.value_cents, e.currency, e.owner_user_id
      from escopo e where e.created_at >= p_from and e.created_at < p_to
    union all
    select 'ganhos', e.closed_at, e.value_cents, e.currency, e.owner_user_id
      from escopo e where e.status = 'won' and not e.valor_pelas_vendas
       and e.closed_at >= p_from and e.closed_at < p_to
    union all
    -- O negócio com venda registrada entra por ELAS, nunca também pelo fechamento.
    select 'ganhos', v.vendida_em, v.valor_cents, v.currency, v.owner_user_id
      from vendas v
    union all
    -- O que já foi vendido não se perdeu nem está em aberto: conta o negócio, sem valor.
    select 'perdidos', e.closed_at, case when e.valor_pelas_vendas then null else e.value_cents end, e.currency, e.owner_user_id
      from escopo e
     where e.status = 'lost'
       and coalesce(e.lost_reason, '') <> 'moved_to_another_pipeline'
       and e.closed_at >= p_from and e.closed_at < p_to
    union all
    select 'em_aberto', e.created_at, case when e.valor_pelas_vendas then null else e.value_cents end, e.currency, e.owner_user_id
      from escopo e where e.status = 'open' and e.created_at >= p_from and e.created_at < p_to
  ),
  fatos_m as (
    select f.tipo, f.instante, f.owner_user_id,
           (f.value_cents is not null and f.currency = m.currency) as na_moeda,
           (f.value_cents is not null and f.currency is distinct from m.currency) as outra_moeda,
           case when f.currency = m.currency then coalesce(f.value_cents, 0) else 0 end as valor
    from fatos f cross join moeda m
  ),
  dias as (
    select d::date as dia
    from cfg, generate_series(
      (p_from at time zone cfg.tz)::date,
      ((p_to - interval '1 microsecond') at time zone cfg.tz)::date,
      interval '1 day'
    ) d
  ),
  fd as (
    select f.tipo, (f.instante at time zone cfg.tz)::date as dia, count(*) as q, sum(f.valor) as v
    from fatos_m f cross join cfg
    group by 1, 2
  ),
  mov as (
    select a.performed_at,
           nullif(coalesce(a.payload->>'to_stage_id', a.payload->>'para'), '') as destino
    from public.crm_lead_activities a
    join escopo e on e.id = a.lead_id
    where a.organization_id = p_org
      and a.type = 'stage_changed'
      and a.performed_at >= p_from and a.performed_at < p_to
  ),
  mov_dia as (
    select (m.performed_at at time zone cfg.tz)::date as dia, count(*) as q
    from mov m cross join cfg
    group by 1
  ),
  abertos as (
    select e.stage_id, e.pipeline_id, count(*) as q,
           sum(case when e.currency = m.currency and not e.valor_pelas_vendas then coalesce(e.value_cents, 0) else 0 end) as v
    from escopo e cross join moeda m
    where e.status = 'open'
    group by e.stage_id, e.pipeline_id
  ),
  por_dono as (
    select f.owner_user_id,
           count(*) filter (where f.tipo = 'criados') as criados,
           count(*) filter (where f.tipo = 'ganhos') as ganhos,
           count(*) filter (where f.tipo = 'perdidos') as perdidos,
           coalesce(sum(f.valor) filter (where f.tipo = 'ganhos'), 0) as valor_ganho,
           count(*) filter (where f.tipo = 'ganhos' and f.na_moeda) as ganhos_na_moeda
    from fatos_m f
    group by f.owner_user_id
  )
  select jsonb_build_object(
    'moeda', (select currency from moeda),
    'fuso', (select tz from cfg),
    'fora_da_moeda', (select count(*) from fatos_m where outra_moeda),
    'tag', (select tag from alvo),
    'tags', coalesce((
      select jsonb_agg(jsonb_build_object('chave', o.chave, 'rotulo', o.rotulo, 'quantidade', o.q)
             order by o.q desc, o.chave)
      from opcoes_de_tag o
    ), '[]'::jsonb),
    'cartoes', jsonb_build_object(
      'criados', (select jsonb_build_object('quantidade', count(*), 'valor_cents', coalesce(sum(valor), 0)) from fatos_m where tipo = 'criados'),
      'ganhos', (select jsonb_build_object('quantidade', count(*), 'valor_cents', coalesce(sum(valor), 0)) from fatos_m where tipo = 'ganhos'),
      'perdidos', (select jsonb_build_object('quantidade', count(*), 'valor_cents', coalesce(sum(valor), 0)) from fatos_m where tipo = 'perdidos'),
      'em_aberto', (select jsonb_build_object('quantidade', count(*), 'valor_cents', coalesce(sum(valor), 0)) from fatos_m where tipo = 'em_aberto'),
      'carteira', (select jsonb_build_object('quantidade', coalesce(sum(q), 0), 'valor_cents', coalesce(sum(v), 0)) from abertos)
    ),
    'diario', coalesce((
      select jsonb_agg(x.obj order by x.dia) from (
        select d.dia, jsonb_build_object(
          'dia', to_char(d.dia, 'YYYY-MM-DD'),
          'criados', coalesce(sum(fd.q) filter (where fd.tipo = 'criados'), 0),
          'criados_valor_cents', coalesce(sum(fd.v) filter (where fd.tipo = 'criados'), 0),
          'ganhos', coalesce(sum(fd.q) filter (where fd.tipo = 'ganhos'), 0),
          'ganhos_valor_cents', coalesce(sum(fd.v) filter (where fd.tipo = 'ganhos'), 0),
          'perdidos', coalesce(sum(fd.q) filter (where fd.tipo = 'perdidos'), 0),
          'perdidos_valor_cents', coalesce(sum(fd.v) filter (where fd.tipo = 'perdidos'), 0),
          'em_aberto', coalesce(sum(fd.q) filter (where fd.tipo = 'em_aberto'), 0),
          'em_aberto_valor_cents', coalesce(sum(fd.v) filter (where fd.tipo = 'em_aberto'), 0),
          'movimentacoes', coalesce((select md.q from mov_dia md where md.dia = d.dia), 0)
        ) as obj
        from dias d left join fd on fd.dia = d.dia
        group by d.dia
      ) x
    ), '[]'::jsonb),
    'etapas', case when p_pipeline is null then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object(
        'stage_id', s.id, 'nome', s.name, 'posicao', s.position,
        'quantidade', coalesce(a.q, 0), 'valor_cents', coalesce(a.v, 0)
      ) order by s.position, s.name)
      from public.crm_stages s
      left join abertos a on a.stage_id = s.id
      where s.organization_id = p_org and s.pipeline_id = p_pipeline and s.is_archived = false
    ), '[]'::jsonb) end,
    'funis', case when p_pipeline is not null then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object(
        'pipeline_id', p.id, 'nome', p.name,
        'quantidade', coalesce(x.q, 0), 'valor_cents', coalesce(x.v, 0)
      ) order by p.position, p.name)
      from public.crm_pipelines p
      left join (select pipeline_id, sum(q) as q, sum(v) as v from abertos group by pipeline_id) x
        on x.pipeline_id = p.id
      where p.organization_id = p_org and p.is_archived = false
    ), '[]'::jsonb) end,
    'movimentacoes', jsonb_build_object(
      'total', (select count(*) from mov),
      'por_etapa', coalesce((
        select jsonb_agg(jsonb_build_object(
          'stage_id', s.id, 'nome', s.name, 'funil', p.name, 'quantidade', x.q
        ) order by x.q desc, p.position, s.position)
        from (select destino, count(*) as q from mov where destino is not null group by destino) x
        join public.crm_stages s on s.id::text = x.destino and s.organization_id = p_org
        join public.crm_pipelines p on p.id = s.pipeline_id
      ), '[]'::jsonb)
    ),
    'atendentes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', d.owner_user_id,
        'criados', d.criados,
        'ganhos', d.ganhos,
        'perdidos', d.perdidos,
        'valor_ganho_cents', d.valor_ganho,
        'ticket_medio_cents', case when d.ganhos_na_moeda > 0
          then round(d.valor_ganho::numeric / d.ganhos_na_moeda) else null end
      ) order by d.valor_ganho desc, d.ganhos desc, d.criados desc, d.owner_user_id nulls last)
      from por_dono d
    ), '[]'::jsonb)
  );
$$;

revoke execute on function public.fn_desempenho_negocios(uuid, timestamptz, timestamptz, uuid, uuid, text) from public, anon;
grant execute on function public.fn_desempenho_negocios(uuid, timestamptz, timestamptz, uuid, uuid, text) to authenticated, service_role;

comment on function public.fn_desempenho_negocios(uuid, timestamptz, timestamptz, uuid, uuid, text) is
  'Migrations 0981, 1057, 1180 e 1307: ganhos = negócios Ganhos sem venda registrada (closed_at) mais cada venda registrada (vendida_em, pelo dono da venda); agregações da aba Negócios de Desempenho (cartões, série diária no fuso da organização, abertos por etapa ou funil, movimentações de etapa, ranking por responsável), com filtro opcional pela tag EFETIVA do negócio (as do negócio somadas às do contato, comparadas por left(lower(btrim), 40)) e as tags em uso. SECURITY INVOKER: a RLS de crm_leads e contacts escopa o atendente.';

notify pgrst, 'reload schema';
