-- manifest: **Última chamada por ferramenta (tela Ferramentas externas da IA, fork Hiperbold, 01/12/2026).** `fn_ultima_chamada_por_ferramenta(p_org, p_desde)` devolve, por `tool_name` que começa com `mcp_`, o início da execução real mais recente (sem teste) que a chamou, lendo `ai_agent_runs.tool_calls`. Uma consulta no lugar de uma por ferramenta. Espelho no apêndice do `supabase/baseline.sql`.
--
-- `security definer` com `search_path = public, pg_temp` porque quem chama é o cliente admin
-- (service_role) a partir de rota/página já autorizada como admin; o filtro por organização é o
-- argumento `p_org`, que o chamador tira da sessão (nunca do corpo). EXECUTE só para service_role.
-- Aceita as duas formas de `tool_calls`: passos `[{step, tool_calls:[{tool_name}]}]` (a gravada
-- pelo runtime) e lista plana `[{tool_name}]`. Só leitura, idempotente (create or replace).

create or replace function public.fn_ultima_chamada_por_ferramenta(p_org uuid, p_desde timestamptz)
returns table (tool_name text, ultima timestamptz)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select c.call ->> 'tool_name' as tool_name,
         max(r.started_at)      as ultima
    from public.ai_agent_runs r
   cross join lateral jsonb_array_elements(
           case when jsonb_typeof(r.tool_calls) = 'array' then r.tool_calls else '[]'::jsonb end
         ) as s(step)
   cross join lateral jsonb_array_elements(
           case when jsonb_typeof(s.step -> 'tool_calls') = 'array'
                then s.step -> 'tool_calls'
                else jsonb_build_array(s.step)
           end
         ) as c(call)
   where r.organization_id = p_org
     and r.started_at >= p_desde
     and coalesce(r.is_dry_run, false) = false
     and jsonb_typeof(c.call -> 'tool_name') = 'string'
     and (c.call ->> 'tool_name') like 'mcp\_%'
   group by c.call ->> 'tool_name';
$fn$;

revoke execute on function public.fn_ultima_chamada_por_ferramenta(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_ultima_chamada_por_ferramenta(uuid, timestamptz) to service_role;
