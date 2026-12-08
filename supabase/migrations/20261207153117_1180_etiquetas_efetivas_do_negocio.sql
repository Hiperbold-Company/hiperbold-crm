-- manifest: Etiquetas efetivas do negócio (parte 1 de 4 da unificação das etiquetas no contato): campo calculado `tags_efetivas(crm_leads)` = etiquetas do negócio somadas às do contato (normalizadas por left(lower(btrim), 40), sem repetir), o Desempenho filtra e lista pela mesma soma, e nasce `fn_contato_remover_etiquetas` (só service_role, ainda sem quem chame); nenhuma escrita muda.

-- ---- etiquetas efetivas do negócio: leitura unificada (migration 1180, fork Hiperbold) ----
-- Decisão do dono: a etiqueta mora no CONTATO. Esta é a parte 1 de 4 — só as
-- LEITURAS passam a enxergar a soma das duas caixas; nenhuma escrita muda (as
-- etiquetas do negócio continuam em crm_leads.tags até a migração de dados).
--
-- `tags_efetivas` é campo calculado do PostgREST, no molde de
-- `tags_do_contato(conversations)` (migration 0323). SECURITY INVOKER: a RLS de
-- `contacts` vale para quem chama. O contato é casado também pela organização
-- do negócio: uma FK cruzada corrompida nunca mistura etiquetas de outra
-- organização. A régua é a de `normalizarTag` (lib/contacts/tag-normalizada.ts):
-- aparar, minúsculas, cortar em 40, descartar vazio, sem repetir; a ordem é a
-- da primeira aparição, contato primeiro.
--
-- Idempotente: `create or replace` + revoke/grant repetíveis.

create or replace function public.tags_efetivas(l public.crm_leads)
  returns text[]
  language sql
  stable
  security invoker
  set search_path = public
as $$
  select coalesce(array_agg(d.t order by d.ord), '{}'::text[])
  from (
    select distinct on (n.t) n.t, n.ord
    from (
      select left(lower(btrim(u.x)), 40) as t, u.ord
      from unnest(
        coalesce((select ct.tags from public.contacts ct
                   where ct.id = l.contact_id and ct.organization_id = l.organization_id), '{}'::text[])
        || coalesce(l.tags, '{}'::text[])
      ) with ordinality as u(x, ord)
    ) n
    where n.t is not null and n.t <> ''
    order by n.t, n.ord
  ) d
$$;

comment on function public.tags_efetivas(public.crm_leads) is
  'Campo calculado do PostgREST: as etiquetas EFETIVAS do negócio — as do contato somadas às do negócio, normalizadas por left(lower(btrim), 40), sem repetir (migration 1180, parte 1 da unificação das etiquetas no contato).';

revoke execute on function public.tags_efetivas(public.crm_leads) from public, anon;
grant  execute on function public.tags_efetivas(public.crm_leads) to authenticated, service_role;

-- Remove etiquetas do CONTATO dentro do UPDATE, comparando pela régua
-- lower(btrim) — irmã de `fn_contato_adicionar_etiquetas` (0682), com a mesma
-- trava (`for update`) e o mesmo silêncio para contato inexistente ou de outra
-- organização (devolve nulo). Ainda sem quem chame: a parte 2 a usa.
create or replace function public.fn_contato_remover_etiquetas(
  p_org uuid,
  p_contato uuid,
  p_etiquetas text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_antes     text[];
  v_removidas text[];
  v_depois    text[];
  v_anonimo   boolean;
begin
  if p_etiquetas is null or cardinality(p_etiquetas) = 0 then
    raise exception 'etiquetas_vazio' using errcode = '22023';
  end if;

  select coalesce(tags, '{}'::text[]), coalesce(is_anonymized, false)
    into v_antes, v_anonimo
    from public.contacts
   where organization_id = p_org and id = p_contato
     for update;
  if not found then
    return null;
  end if;

  -- Contato anonimizado (LGPD) não é reescrito: devolve o que tem, sem mexer.
  if v_anonimo then
    return jsonb_build_object('tags', to_jsonb(v_antes), 'removidas', '[]'::jsonb);
  end if;

  v_removidas := array(
    select t from unnest(v_antes) as t
     where lower(btrim(t)) in (select lower(btrim(x)) from unnest(p_etiquetas) as x)
  );

  if cardinality(v_removidas) = 0 then
    return jsonb_build_object('tags', to_jsonb(v_antes), 'removidas', '[]'::jsonb);
  end if;

  update public.contacts
     set tags = array(
           select t from unnest(coalesce(tags, '{}'::text[])) with ordinality as u(t, ord)
            where lower(btrim(t)) not in (select lower(btrim(x)) from unnest(p_etiquetas) as x)
            order by ord
         ),
         updated_at = now()
   where organization_id = p_org and id = p_contato
   returning tags into v_depois;

  return jsonb_build_object(
    'tags', to_jsonb(coalesce(v_depois, '{}'::text[])),
    'removidas', to_jsonb(v_removidas)
  );
end
$fn$;

-- As DUAS origens de EXECUTE (grant a PUBLIC da criação e o default ACL do
-- baseline para anon/authenticated): esta função ESCREVE e não decide papel nem
-- organização — isso é de quem chama, pelo service role.
revoke all on function public.fn_contato_remover_etiquetas(uuid, uuid, text[]) from public, anon, authenticated;
grant execute on function public.fn_contato_remover_etiquetas(uuid, uuid, text[]) to service_role;

comment on function public.fn_contato_remover_etiquetas(uuid, uuid, text[]) is
  'Remove etiquetas do contato DENTRO do UPDATE (comparando por lower(btrim)) e devolve {tags, removidas}. Irmã de fn_contato_adicionar_etiquetas. Não decide papel nem organização — isso é de quem chama (migration 1180).';

-- O Desempenho filtra pela MESMA soma (negócio + contato), com a régua de
-- tags_efetivas. Mesma assinatura; grants repetidos.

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
           l.closed_at, l.stage_id, l.pipeline_id, l.lost_reason,
           -- 1180: as etiquetas EFETIVAS do negócio = as do negócio somadas às do
           -- contato dele (mesma organização). Grafia crua, para o rótulo da
           -- opção; a régua de comparação é aplicada abaixo.
           coalesce(l.tags, '{}'::text[]) || coalesce(c.tags, '{}'::text[]) as tags
    from public.crm_leads l
    left join public.contacts c
      on c.id = l.contact_id and c.organization_id = l.organization_id
    where l.organization_id = p_org
      and (p_pipeline is null or l.pipeline_id = p_pipeline)
      and (p_owner is null or l.owner_user_id = p_owner)
  ),
  escopo as (
    select b.id, b.status, b.value_cents, b.currency, b.owner_user_id, b.created_at,
           b.closed_at, b.stage_id, b.pipeline_id, b.lost_reason
    from base b cross join alvo
    where alvo.tag is null
       or exists (select 1 from unnest(b.tags) t where left(lower(btrim(t)), 40) = alvo.tag)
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
      select e.currency from escopo e
      where e.value_cents is not null and e.currency is not null
        and ((e.created_at >= p_from and e.created_at < p_to)
          or (e.closed_at >= p_from and e.closed_at < p_to)
          or e.status = 'open')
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
      from escopo e where e.status = 'won' and e.closed_at >= p_from and e.closed_at < p_to
    union all
    select 'perdidos', e.closed_at, e.value_cents, e.currency, e.owner_user_id
      from escopo e
     where e.status = 'lost'
       and coalesce(e.lost_reason, '') <> 'moved_to_another_pipeline'
       and e.closed_at >= p_from and e.closed_at < p_to
    union all
    select 'em_aberto', e.created_at, e.value_cents, e.currency, e.owner_user_id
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
           sum(case when e.currency = m.currency then coalesce(e.value_cents, 0) else 0 end) as v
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
  'Migrations 0981, 1057 e 1180: agregações da aba Negócios de Desempenho (cartões, série diária no fuso da organização, abertos por etapa ou funil, movimentações de etapa, ranking por responsável), com filtro opcional pela tag EFETIVA do negócio (as do negócio somadas às do contato, comparadas por left(lower(btrim), 40)) e as tags em uso. SECURITY INVOKER: a RLS de crm_leads e contacts escopa o atendente.';

-- As grafias gravadas que a tag normalizada alcança, agora nas DUAS caixas
-- (negócio e contato da mesma organização). A lista paginada passa a filtrar
-- por `tags_efetivas` e usa esta função só para saber se há o que listar.
create or replace function public.fn_desempenho_grafias_da_tag(
  p_org uuid,
  p_tag text
) returns text[]
language sql stable
security invoker
set search_path = public
as $$
  -- Teto de 200 grafias (ordem estável).
  select coalesce(array_agg(g.t order by g.t), '{}'::text[])
  from (
    select distinct t
    from public.crm_leads l
    left join public.contacts c
      on c.id = l.contact_id and c.organization_id = l.organization_id
    cross join lateral unnest(coalesce(l.tags, '{}'::text[]) || coalesce(c.tags, '{}'::text[])) t
    where l.organization_id = p_org
      and nullif(left(lower(btrim(coalesce(p_tag, ''))), 40), '') is not null
      and left(lower(btrim(t)), 40) = left(lower(btrim(p_tag)), 40)
    order by t
    limit 200
  ) g;
$$;

revoke execute on function public.fn_desempenho_grafias_da_tag(uuid, text) from public, anon;
grant execute on function public.fn_desempenho_grafias_da_tag(uuid, text) to authenticated, service_role;

comment on function public.fn_desempenho_grafias_da_tag(uuid, text) is
  'Migrations 1057 e 1180: grafias gravadas em crm_leads.tags e no contato do negócio que a tag normalizada (left(lower(btrim), 40)) alcança. SECURITY INVOKER.';

notify pgrst, 'reload schema';
