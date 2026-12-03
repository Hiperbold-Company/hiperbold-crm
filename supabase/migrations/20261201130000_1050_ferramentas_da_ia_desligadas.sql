-- manifest: **Chave liga/desliga e usos das ferramentas da IA (fork Hiperbold, Leva 4).** Tabela `ai_tools_desligadas` (organização + nome da ferramenta, quem desligou e quando), espelho da `ai_skills_desligadas` (1043): a linha presente tira a ferramenta de TODOS os agentes da organização no turno (a ponte `lib/ai/runtime/tools.ts` não a monta) sem mexer nos `tool_ids` dos agentes; apagar a linha liga de novo. RLS de leitura por membro; escrita só do service role (rota com papel manager e auditoria). Duas funções de leitura sobre `agent_turn_traces.ferramentas`: `fn_usos_de_ferramentas_no_mes(p_org, p_desde)` conta as chamadas por ferramenta desde o início do mês (fuso da organização, calculado por quem chama) e `fn_ultimas_execucoes_de_ferramenta(p_org, p_tool, p_desde, p_limite)` devolve as mais recentes (quando, agente, estado, sem o texto do erro). Só turnos reais (sem prévia nem teste). Invoker, só para service_role, filtram p_org no corpo. Espelho no apêndice do `supabase/baseline.sql`.
-- Cria função: entra ANTES da VARREDURA anon.

-- (1) Quais ferramentas a organização desligou. Mesmo molde da 1049 (`ai_tools_confirmacao`):
-- desligar e ligar são um insert/delete por nome, sem tocar em `ai_agent_versions.tool_ids`.
create table if not exists public.ai_tools_desligadas (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  tool_name text not null,
  desligada_por uuid references auth.users(id) on delete set null,
  desligada_em timestamptz not null default now(),
  primary key (organization_id, tool_name),
  constraint ai_tools_desligadas_nome_tamanho check (char_length(tool_name) between 1 and 120)
);

alter table public.ai_tools_desligadas enable row level security;

revoke all on public.ai_tools_desligadas from public, anon, authenticated, service_role;
grant select on public.ai_tools_desligadas to authenticated;
grant select, insert, delete on public.ai_tools_desligadas to service_role;

drop policy if exists tenant_isolation_ai_tools_desligadas_all on public.ai_tools_desligadas;
create policy tenant_isolation_ai_tools_desligadas_all on public.ai_tools_desligadas for select
  to authenticated
  using (organization_id in (select public.fn_user_org_ids()));

comment on table public.ai_tools_desligadas is
  'Migration 1050 (fork Hiperbold): ferramentas da IA desligadas por organização. Linha presente = a ferramenta de mesmo nome não é montada no turno de nenhum agente da organização (lib/ai/runtime/tools.ts, pickToolsFromMcp) e a confirmação pendente dela não executa. Escrita pela rota PUT /api/v1/ai/ferramentas/[name]/ligada (manager, auditada).';

-- (2) Usos no mês: cada chamada registrada no traço do turno conta uma vez (a ferramenta chamada
-- duas vezes no mesmo turno conta duas). Só turno real: `job_id` presente e `is_dry_run` falso.
-- O índice `agent_turn_traces_org_created_idx` (organização, created_at desc) cobre o recorte.
create or replace function public.fn_usos_de_ferramentas_no_mes(p_org uuid, p_desde timestamptz)
returns table (tool_name text, usos bigint)
language sql
stable
security invoker
set search_path = public, pg_temp
as $fn$
  select f.item ->> 'nome' as tool_name, count(*)::bigint as usos
    from public.agent_turn_traces t
   cross join lateral jsonb_array_elements(
           case when jsonb_typeof(t.ferramentas) = 'array' then t.ferramentas else '[]'::jsonb end
         ) as f(item)
   where t.organization_id = p_org
     and t.created_at >= p_desde
     and t.job_id is not null
     and t.is_dry_run = false
     and jsonb_typeof(f.item -> 'nome') = 'string'
   group by f.item ->> 'nome';
$fn$;

revoke execute on function public.fn_usos_de_ferramentas_no_mes(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_usos_de_ferramentas_no_mes(uuid, timestamptz) to service_role;

-- (3) Últimas execuções de UMA ferramenta: quando, qual agente (nome só da mesma organização) e o
-- estado (ok | falhou | bloqueada). Nunca o `erro`, que pode ser texto livre. A janela `p_desde`
-- limita a varredura (não há índice no jsonb); o teto de linhas fica no corpo (1 a 20).
create or replace function public.fn_ultimas_execucoes_de_ferramenta(
  p_org uuid,
  p_tool text,
  p_desde timestamptz,
  p_limite int default 5
)
returns table (executada_em timestamptz, agent_id uuid, agent_name text, estado text)
language sql
stable
security invoker
set search_path = public, pg_temp
as $fn$
  select t.created_at as executada_em,
         t.agent_id,
         a.name as agent_name,
         f.item ->> 'estado' as estado
    from public.agent_turn_traces t
   cross join lateral jsonb_array_elements(
           case when jsonb_typeof(t.ferramentas) = 'array' then t.ferramentas else '[]'::jsonb end
         ) with ordinality as f(item, posicao)
    left join public.ai_agents a
      on a.id = t.agent_id and a.organization_id = t.organization_id
   where t.organization_id = p_org
     and t.created_at >= p_desde
     and t.job_id is not null
     and t.is_dry_run = false
     and t.ferramentas @> jsonb_build_array(jsonb_build_object('nome', p_tool))
     and f.item ->> 'nome' = p_tool
   order by t.created_at desc, f.posicao desc
   limit least(greatest(coalesce(p_limite, 5), 1), 20);
$fn$;

revoke execute on function public.fn_ultimas_execucoes_de_ferramenta(uuid, text, timestamptz, int) from public, anon, authenticated;
grant execute on function public.fn_ultimas_execucoes_de_ferramenta(uuid, text, timestamptz, int) to service_role;

notify pgrst, 'reload schema';
