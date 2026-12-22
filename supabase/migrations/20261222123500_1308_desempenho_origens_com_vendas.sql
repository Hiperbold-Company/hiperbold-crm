-- manifest: Desempenho, aba Origens, conta a venda registrada: ganhos e valor pela data de cada venda quando o negócio tem vendas, senão pelo fechamento como antes; a taxa de ganho segue por negócio. Mesma assinatura e mesmos grants.
--
-- Parte da definição da 1300 (último toque e anúncio). Empresa sem venda registrada recebe o mesmo resultado
-- (provado em tests/invariants/vendas-do-negocio.test.ts, contra o corpo antigo). Idempotente.
--
-- Com filtro de atendente: criado, aberto e perdido seguem o dono do NEGÓCIO; a venda segue o dono DELA (1305).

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
           (d.meu and l.created_at >= p_from and l.created_at < p_to) as criado,
           -- 1308: negócio com venda registrada é ganho pela data das vendas; os demais, pelo fechamento.
           case when l.valor_pelas_vendas then vd.q
                when l.status = 'won' and l.closed_at >= p_from and l.closed_at < p_to then 1
                else 0 end as ganhos_no_periodo,
           case when l.valor_pelas_vendas then vd.v else l.value_cents end as valor_ganho_cents,
           (d.meu and l.status = 'lost' and coalesce(l.lost_reason, '') <> 'moved_to_another_pipeline'
              and l.closed_at >= p_from and l.closed_at < p_to) as perdido_no_periodo,
           nullif(lower(btrim(t.utm->>'utm_source')), '') as src,
           nullif(lower(btrim(t.utm->>'utm_medium')), '') as med,
           nullif(lower(btrim(t.utm->>'utm_campaign')), '') as camp,
           -- A CHAVE do anúncio é o id quando há id; senão o nome. O NOME é o que a tela mostra, e
           -- pode faltar (só id): a rota completa pelo cache de nomes da plataforma.
           lower(coalesce(a.ad->>'id', a.ad->>'nome')) as anuncio,
           a.ad->>'id' as anuncio_id, a.ad->>'nome' as anuncio_nome, a.ad->>'campanha' as anuncio_campanha
    from public.crm_leads l
    cross join lateral (select (p_owner is null or l.owner_user_id is not distinct from p_owner) as meu) d
    left join public.contacts c on c.id = l.contact_id and c.organization_id = l.organization_id
    -- O ÚLTIMO TOQUE (migration 1262): o retrato inteiro do último recadastro quando ele traz
    -- alguma UTM; senão os campos do negócio (o primeiro toque). Nunca chave a chave: misturar o
    -- utm_source de um envio com o utm_campaign de outro inventaria uma origem.
    cross join lateral (
      select case
               when (l.source_metadata->'ultimo_toque')
                    ?| array['utm_source','utm_medium','utm_campaign','utm_content','utm_term']
               then l.source_metadata->'ultimo_toque'
               else l.custom_fields
             end as utm,
             (l.source_metadata->'ultimo_toque')
               ?| array['utm_source','utm_medium','utm_campaign','utm_content','utm_term'] as por_ultimo_toque
    ) t
    -- O ANÚNCIO DA MENSAGEM QUE ABRIU O NEGÓCIO (migration 1300), a mesma ordem do bloco "Origem"
    -- da ficha (`app/api/v1/leads/[id]/origem/route.ts`): a mensagem da prova de nascimento; senão,
    -- na conversa do registro de nascimento, a última entrada com anúncio até 10 min antes. O
    -- recorte por `sent_at` só existe para usar o índice (conversation_id, sent_at).
    left join lateral (
      select m.metadata->'anuncio' as anuncio
      from public.messages m
      where m.id = case
              when l.source_metadata #>> '{meta_capi_lead_birth_v1,message_id}'
                   ~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
              then (l.source_metadata #>> '{meta_capi_lead_birth_v1,message_id}')::uuid
            end
        and m.organization_id = l.organization_id
        and jsonb_typeof(m.metadata->'anuncio') = 'object'
        and not coalesce(t.por_ultimo_toque, false)
        and not coalesce(c.is_anonymized, false)
    ) prova on true
    left join lateral (
      select m.metadata->'anuncio' as anuncio
      from (
        select ativ.source_id
        from public.crm_lead_activities ativ
        where ativ.organization_id = l.organization_id and ativ.lead_id = l.id
          and ativ.type = 'lead_created' and ativ.source_module = 'canal.ingest'
        order by ativ.performed_at
        limit 1
      ) nasc
      join public.messages m on m.conversation_id = nasc.source_id
      where prova.anuncio is null
        and not coalesce(t.por_ultimo_toque, false)
        and not coalesce(c.is_anonymized, false)
        and m.organization_id = l.organization_id
        and m.direction = 'inbound'
        and m.sent_at >= l.created_at - interval '1 day' and m.sent_at <= l.created_at + interval '1 day'
        and m.created_at >= l.created_at - interval '10 minutes' and m.created_at <= l.created_at
        and jsonb_typeof(m.metadata->'anuncio') = 'object'
      order by m.created_at desc
      limit 1
    ) conversa on true
    -- De onde sai o anúncio, sempre de UMA fonte inteira (nunca o nome de uma com a campanha de outra):
    -- último toque com UTM > mensagem de abertura > envio do formulário > campos do negócio > contato.
    -- O contato (primeiro toque da pessoa) só responde pelo negócio que não tem rastreio próprio.
    cross join lateral (
      select coalesce(
        case when t.por_ultimo_toque then jsonb_build_object(
          'nome', nullif(btrim(t.utm->>'utm_content'), ''), 'campanha', nullif(btrim(t.utm->>'utm_campaign'), '')) end,
        (select jsonb_build_object('id', nullif(btrim(x.anuncio->>'ad_id'), ''), 'nome', nullif(btrim(x.anuncio->>'titulo'), ''))
           from (select coalesce(prova.anuncio, conversa.anuncio) as anuncio) x
          where nullif(btrim(x.anuncio->>'ad_id'), '') is not null or nullif(btrim(x.anuncio->>'titulo'), '') is not null),
        case when nullif(btrim(l.source_metadata->>'webhook_source_id'), '') is not null
              and (nullif(btrim(l.source_metadata->>'ad_id'), '') is not null or nullif(btrim(l.source_metadata->>'ad_name'), '') is not null)
             then jsonb_build_object(
               'id', nullif(btrim(l.source_metadata->>'ad_id'), ''),
               'nome', coalesce(nullif(btrim(l.source_metadata->>'ad_name'), ''), nullif(btrim(l.custom_fields->>'utm_content'), '')),
               'campanha', coalesce(nullif(btrim(l.source_metadata->>'campaign_name'), ''), nullif(btrim(l.custom_fields->>'utm_campaign'), ''))) end,
        case when l.custom_fields ?| array['utm_source','utm_medium','utm_campaign','utm_content','utm_term']
             then jsonb_build_object(
               'nome', nullif(btrim(l.custom_fields->>'utm_content'), ''), 'campanha', nullif(btrim(l.custom_fields->>'utm_campaign'), '')) end,
        case when not coalesce(c.is_anonymized, false) and coalesce(nullif(btrim(c.source_metadata->>'ad_platform'), ''), 'site') <> 'site'
             then jsonb_build_object(
               'id', nullif(btrim(c.source_metadata->>'ad_id'), ''),
               'nome', coalesce(nullif(btrim(c.source_metadata->>'ad_name'), ''), nullif(btrim(c.source_metadata->>'ad_title'), '')),
               'campanha', nullif(btrim(c.source_metadata->>'campaign_name'), '')) end
      ) as ad
    ) a
    cross join lateral (
      select count(*)::int as q, sum(v.valor_cents)::bigint as v
        from public.crm_lead_vendas v
       where l.valor_pelas_vendas
         and v.lead_id = l.id and v.organization_id = l.organization_id
         and (p_owner is null or v.owner_user_id = p_owner)
         and v.vendida_em >= p_from and v.vendida_em < p_to
    ) vd
    where l.organization_id = p_org
      and (p_pipeline is null or l.pipeline_id = p_pipeline)
      -- O negócio com vendas entra mesmo de outro dono: quem decide é o dono de cada venda.
      and (p_owner is null or l.owner_user_id = p_owner or l.valor_pelas_vendas)
      and ((d.meu and l.created_at >= p_from and l.created_at < p_to)
        or (d.meu and l.status in ('won', 'lost') and l.closed_at >= p_from and l.closed_at < p_to)
        or vd.q > 0)
  ),
  moeda as (
    select coalesce((
      select e.currency from escopo e
      where e.value_cents is not null and e.currency is not null
      group by e.currency order by count(*) desc, e.currency limit 1
    ), 'BRL') as currency
  ),
  -- A SOMA DE VENDAS MORA AQUI, e só aqui: `ganhos_no_periodo` (escopo) e `valor` alimentam as quatro
  -- dimensões.
  base as (
    select e.src, e.med, e.camp, e.anuncio, e.criado, e.ganhos_no_periodo, e.perdido_no_periodo,
           (e.criado and e.status = 'open') as aberto,
           case when e.currency = m.currency then coalesce(e.valor_ganho_cents, 0) else 0 end as valor
    from escopo e cross join moeda m
  ),
  linhas as (
    select 'source'::text as dim, src as chave, criado, ganhos_no_periodo, perdido_no_periodo, aberto, valor from base
    union all select 'medium', med, criado, ganhos_no_periodo, perdido_no_periodo, aberto, valor from base
    union all select 'campaign', camp, criado, ganhos_no_periodo, perdido_no_periodo, aberto, valor from base
    union all select 'ad', anuncio, criado, ganhos_no_periodo, perdido_no_periodo, aberto, valor from base
  ),
  agg as (
    select dim, chave,
           count(*) filter (where criado) as total,
           coalesce(sum(ganhos_no_periodo), 0) as ganhos,
           -- A taxa é por NEGÓCIO: três recompras do mesmo negócio não passam de 100%.
           count(*) filter (where ganhos_no_periodo > 0) as negocios_ganhos,
           count(*) filter (where perdido_no_periodo) as perdidos,
           count(*) filter (where aberto) as abertos,
           coalesce(sum(valor) filter (where ganhos_no_periodo > 0), 0) as valor_ganho
    from linhas
    group by dim, chave
  ),
  ordenado as (
    select a.*, row_number() over (partition by a.dim order by a.total desc, a.ganhos desc, a.chave nulls last) as rn
    from agg a
    where a.dim <> 'ad'
  ),
  -- Anúncio ordena pelo que VENDEU, e "(sem anúncio)" fica no fim sem gastar vaga das 50.
  nomes as (
    select e.anuncio as chave, max(e.anuncio_id) as anuncio_id, max(e.anuncio_nome) as nome,
           max(e.anuncio_campanha) as campanha
    from escopo e where e.anuncio is not null group by e.anuncio
  ),
  anuncios as (
    select a.*, n.anuncio_id, n.nome, n.campanha,
           row_number() over (order by (a.chave is null), a.valor_ganho desc, a.total desc, a.ganhos desc, a.chave) as rn
    from agg a left join nomes n on n.chave = a.chave
    where a.dim = 'ad'
  )
  select jsonb_build_object(
    'moeda', (select currency from moeda),
    'total', (select count(*) from escopo where criado),
    'limite', 50,
    'por_source', coalesce((select jsonb_agg(jsonb_build_object(
        'chave', o.chave, 'total', o.total, 'ganhos', o.ganhos, 'perdidos', o.perdidos,
        'abertos', o.abertos, 'valor_ganho_cents', o.valor_ganho,
        'taxa_de_ganho', case when o.total > 0 then round(o.negocios_ganhos::numeric / o.total, 4) else 0 end
      ) order by o.rn) from ordenado o where o.dim = 'source' and o.rn <= 50), '[]'::jsonb),
    'por_medium', coalesce((select jsonb_agg(jsonb_build_object(
        'chave', o.chave, 'total', o.total, 'ganhos', o.ganhos, 'perdidos', o.perdidos,
        'abertos', o.abertos, 'valor_ganho_cents', o.valor_ganho,
        'taxa_de_ganho', case when o.total > 0 then round(o.negocios_ganhos::numeric / o.total, 4) else 0 end
      ) order by o.rn) from ordenado o where o.dim = 'medium' and o.rn <= 50), '[]'::jsonb),
    'por_campaign', coalesce((select jsonb_agg(jsonb_build_object(
        'chave', o.chave, 'total', o.total, 'ganhos', o.ganhos, 'perdidos', o.perdidos,
        'abertos', o.abertos, 'valor_ganho_cents', o.valor_ganho,
        'taxa_de_ganho', case when o.total > 0 then round(o.negocios_ganhos::numeric / o.total, 4) else 0 end
      ) order by o.rn) from ordenado o where o.dim = 'campaign' and o.rn <= 50), '[]'::jsonb),
    'por_anuncio', coalesce((select jsonb_agg(jsonb_build_object(
        'chave', o.chave, 'total', o.total, 'ganhos', o.ganhos, 'perdidos', o.perdidos,
        'abertos', o.abertos, 'valor_ganho_cents', o.valor_ganho,
        'taxa_de_ganho', case when o.total > 0 then round(o.negocios_ganhos::numeric / o.total, 4) else 0 end,
        'anuncio_id', o.anuncio_id, 'nome', o.nome, 'campanha', o.campanha
      ) order by o.rn) from anuncios o where o.rn <= 50 or o.chave is null), '[]'::jsonb),
    'cortado', jsonb_build_object(
      'source', (select count(*) > 50 from agg where dim = 'source'),
      'medium', (select count(*) > 50 from agg where dim = 'medium'),
      'campaign', (select count(*) > 50 from agg where dim = 'campaign'),
      'ad', (select count(*) > 50 from agg where dim = 'ad' and chave is not null)
    )
  );
$$;

revoke execute on function public.fn_desempenho_origens(uuid, timestamptz, timestamptz, uuid, uuid) from public, anon;
grant execute on function public.fn_desempenho_origens(uuid, timestamptz, timestamptz, uuid, uuid) to authenticated, service_role;

comment on function public.fn_desempenho_origens(uuid, timestamptz, timestamptz, uuid, uuid) is
  'Migrations 0981, 1099, 1262, 1300 e 1308: negócios criados no período por utm_source, utm_medium, utm_campaign e anúncio do ÚLTIMO toque (source_metadata.ultimo_toque quando traz UTM; senão custom_fields, o primeiro toque); ganhos, perdidos e valor ganho pela data de fechamento (closed_at) no período, ou pela data de cada venda registrada quando o negócio tem vendas (a taxa conta negócios). SECURITY INVOKER: a RLS de crm_leads escopa o atendente.';

notify pgrst, 'reload schema';
