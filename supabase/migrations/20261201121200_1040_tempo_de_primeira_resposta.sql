-- manifest: fn_tempo_primeira_resposta (média agregada da 1ª resposta humana da organização no período, com a contagem de pares) para o cartão "Tempo de resposta" de Atividades; mesma regra do ttfr de fn_attendant_metrics, sem o group by.
--
-- SECURITY INVOKER (como fn_attendant_metrics): roda com a RLS de quem chama e filtra a organização
-- explicitamente. Sem par válido a média sai null (não medida), nunca 0.

create or replace function public.fn_tempo_primeira_resposta(
  p_org uuid,
  p_desde timestamptz,
  p_ate timestamptz,
  p_owner uuid default null
) returns table (media_segundos numeric, pares bigint)
language sql stable
set search_path = public
as $$
  with candidatas as (
    select distinct m.conversation_id
    from public.messages m
    where m.organization_id = p_org
      and m.direction = 'outbound'
      and m.sent_by_user_id is not null
      and m.sent_at >= p_desde
      and m.sent_at < p_ate
  ),
  pares as (
    select extract(epoch from (fr.first_human_out - fr.first_in)) as segundos
    from public.conversations c
    join candidatas k on k.conversation_id = c.id
    cross join lateral (
      select
        min(m.sent_at) filter (where m.direction = 'inbound') as first_in,
        min(m.sent_at) filter (
          where m.direction = 'outbound' and m.sent_by_user_id is not null
        ) as first_human_out
      from public.messages m
      where m.conversation_id = c.id
    ) fr
    where c.organization_id = p_org
      and c.assigned_to_user_id is not null
      and (p_owner is null or c.assigned_to_user_id = p_owner)
      and fr.first_in is not null
      and fr.first_human_out is not null
      and fr.first_human_out > fr.first_in
      and fr.first_human_out >= p_desde and fr.first_human_out < p_ate
  )
  select avg(segundos)::numeric as media_segundos, count(*)::bigint as pares
  from pares;
$$;

revoke all on function public.fn_tempo_primeira_resposta(uuid, timestamptz, timestamptz, uuid)
  from public, anon;
grant execute on function public.fn_tempo_primeira_resposta(uuid, timestamptz, timestamptz, uuid)
  to authenticated, service_role;
