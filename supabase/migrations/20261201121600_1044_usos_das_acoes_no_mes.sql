-- manifest: **Usos no mês das Ações da IA (fork Hiperbold, Leva 3).** Função `fn_usos_de_skills_no_mes(p_org, p_desde)` conta, por nome de skill, os TURNOS (job distinto) em que a skill casou de verdade (`skill_activations.trigger = 'hard'`; o quase-acerto `probe` não conta) desde o início do mês no fuso da organização, agregando no banco em vez de paginar linhas no TypeScript. Invoker, só para service_role, filtra p_org no corpo. Espelho no apêndice do `supabase/baseline.sql`.

create or replace function public.fn_usos_de_skills_no_mes(p_org uuid, p_desde timestamptz)
returns table (skill_name text, usos bigint)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select a.skill_name, count(distinct coalesce(a.job_id, a.id))::bigint
    from public.skill_activations a
   where a.organization_id = p_org
     and a.trigger = 'hard'
     and a.created_at >= p_desde
   group by a.skill_name;
$$;

revoke execute on function public.fn_usos_de_skills_no_mes(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_usos_de_skills_no_mes(uuid, timestamptz) to service_role;
