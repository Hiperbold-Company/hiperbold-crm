-- manifest: **Últimas execuções de cada ferramenta da IA com a conversa (IA › Ações).** Função nova `fn_execucoes_recentes_de_ferramenta(p_org, p_tool, p_desde, p_limite)`: o mesmo recorte da `fn_ultimas_execucoes_de_ferramenta` (1050) sobre `agent_turn_traces.ferramentas` — só turno real, sem prévia nem teste, sem o texto do erro — e mais a conversa do turno e o nome de exibição do contato, para o painel mostrar "Abrir conversa". O traço não tem FK para conversa nem contato, então os dois joins exigem a MESMA organização do traço: conversa apagada ou de outra organização volta nula (sem link). Função nova em vez de mudar a da 1050 porque `create or replace` não troca as colunas de `returns table`. Invoker, só para service_role, filtra p_org no corpo. Espelho no apêndice do `supabase/baseline.sql`.
-- 1073 — Últimas execuções de uma ferramenta da IA, com a conversa e o contato.
--
-- Quem chama é a rota GET /api/v1/ai/ferramentas/{name}/execucoes (papel manager, que enxerga
-- a organização inteira em `fn_can_view_conversation`), com o admin client e a organização da
-- sessão. Devolve só o nome de exibição do contato: nada de telefone, e-mail nem os argumentos
-- da ferramenta. O recorte `p_desde` limita a varredura (o índice
-- `agent_turn_traces_org_created_idx` cobre organização + created_at; o jsonb não tem índice).
create or replace function public.fn_execucoes_recentes_de_ferramenta(
  p_org uuid,
  p_tool text,
  p_desde timestamptz,
  p_limite int default 5
)
returns table (
  executada_em timestamptz,
  agent_id uuid,
  agent_name text,
  estado text,
  conversation_id uuid,
  contact_name text
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $fn$
  select t.created_at as executada_em,
         t.agent_id,
         a.name as agent_name,
         f.item ->> 'estado' as estado,
         -- Contato pessoal: a caixa de entrada esconde a conversa até do gerente (404);
         -- aqui ela também não aparece, nem o nome, nem o link.
         case when coalesce(ct.is_personal, false) then null else c.id end as conversation_id,
         case when coalesce(ct.is_personal, false) then null
              else coalesce(nullif(btrim(ct.display_name), ''), nullif(btrim(ct.name), '')) end as contact_name
    from public.agent_turn_traces t
   cross join lateral jsonb_array_elements(
           case when jsonb_typeof(t.ferramentas) = 'array' then t.ferramentas else '[]'::jsonb end
         ) with ordinality as f(item, posicao)
    left join public.ai_agents a
      on a.id = t.agent_id and a.organization_id = t.organization_id
    left join public.conversations c
      on c.id = t.conversation_id and c.organization_id = t.organization_id
    left join public.contacts ct
      on ct.id = c.contact_id and ct.organization_id = c.organization_id
   where t.organization_id = p_org
     and t.created_at >= p_desde
     and t.job_id is not null
     and t.is_dry_run = false
     and t.ferramentas @> jsonb_build_array(jsonb_build_object('nome', p_tool))
     and f.item ->> 'nome' = p_tool
   order by t.created_at desc, f.posicao desc
   limit least(greatest(coalesce(p_limite, 5), 1), 20);
$fn$;

revoke execute on function public.fn_execucoes_recentes_de_ferramenta(uuid, text, timestamptz, int) from public, anon, authenticated;
grant execute on function public.fn_execucoes_recentes_de_ferramenta(uuid, text, timestamptz, int) to service_role;

notify pgrst, 'reload schema';
