-- manifest: fn_negocios_criados_por_automacao: negócios criados por cada automação no mês e no anterior, agregados no banco (tela Automações, B38/B39); mais um índice parcial na trilha de efeitos concluídos
--
-- Fonte: o evento `effect_done` da execução guarda `payload.detalhes[]` com
-- `{tipo:'create_deal', resultado:'criado', lead_id}` quando o bloco "Criar negócio" abriu um
-- negócio novo (`ja_existia` e `movido` NÃO contam). A automação é `followup_enrollments.pointer_id`.
-- Conta `lead_id` DISTINTO por automação: um replay do mesmo efeito nunca conta duas vezes.
--
-- SECURITY INVOKER: a página lê pela sessão e a RLS das duas tabelas (`organization_id in
-- fn_user_org_ids()`) já limita à organização do chamador; `p_org` é filtro adicional nos dois lados,
-- nunca a única barreira. Janelas: mês = `created_at >= p_inicio_mes`; mês anterior =
-- `[p_inicio_mes_anterior, p_inicio_mes)`. Automação sem negócio criado nas duas janelas não volta.

create or replace function public.fn_negocios_criados_por_automacao(
  p_org uuid,
  p_inicio_mes timestamptz,
  p_inicio_mes_anterior timestamptz
)
returns table (pointer_id uuid, mes bigint, mes_anterior bigint)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select en.pointer_id,
         count(distinct d.item ->> 'lead_id') filter (where ev.created_at >= p_inicio_mes) as mes,
         count(distinct d.item ->> 'lead_id') filter (where ev.created_at < p_inicio_mes) as mes_anterior
    from public.followup_enrollment_events ev
    join public.followup_enrollments en
      on en.id = ev.enrollment_id
     and en.organization_id = ev.organization_id
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(ev.payload -> 'detalhes') = 'array' then ev.payload -> 'detalhes' else '[]'::jsonb end
    ) as d(item)
   where ev.organization_id = p_org
     and en.organization_id = p_org
     and ev.event_type = 'effect_done'
     and ev.created_at >= p_inicio_mes_anterior
     and d.item ->> 'tipo' = 'create_deal'
     and d.item ->> 'resultado' = 'criado'
   group by en.pointer_id;
$$;

revoke execute on function public.fn_negocios_criados_por_automacao(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.fn_negocios_criados_por_automacao(uuid, timestamptz, timestamptz) to authenticated, service_role;

create index if not exists idx_followup_events_effect_done_org_tempo
  on public.followup_enrollment_events (organization_id, created_at)
  where event_type = 'effect_done';

notify pgrst, 'reload schema';
