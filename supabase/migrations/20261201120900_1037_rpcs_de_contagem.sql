-- manifest: Três contagens da Leva 1 passam a agregar no banco em vez de paginar linhas no TypeScript: `fn_conversas_no_mes_por_agente` (conversas distintas por agente no mês, definer só para service_role, filtra p_org no corpo), `fn_resumo_webhooks_por_entrada` (chamadas na janela e a chamada mais recente por entrada, invoker) e `fn_jev_uso_no_mes` (decisões/comparadas/concordaram por tarefa, invoker). Sem tabela nem coluna nova; o teto de 1000 linhas do PostgREST e as 50 páginas deixam de existir.

-- Conversas DISTINTAS por agente no mês. O chamador é o client ADMIN (service role, sem RLS):
-- a organização vem do servidor (sessão) e é filtrada aqui no corpo. Mesma regra do TypeScript
-- anterior: só execução real (is_dry_run = false), só com conversa, a partir de p_desde.
create or replace function public.fn_conversas_no_mes_por_agente(p_org uuid, p_desde timestamptz)
returns table (agent_id uuid, conversas bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.agent_id, count(distinct r.conversation_id)::bigint
    from public.ai_agent_runs r
   where r.organization_id = p_org
     and r.is_dry_run = false
     and r.conversation_id is not null
     and r.started_at >= p_desde
   group by r.agent_id;
$$;

revoke execute on function public.fn_conversas_no_mes_por_agente(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_conversas_no_mes_por_agente(uuid, timestamptz) to service_role;

-- Resumo por entrada de webhook: chamadas desde p_desde e a chamada MAIS RECENTE de cada entrada.
-- security invoker: a RLS de webhook_lead_captures (leitura de gerente) continua valendo para
-- quem chama; o filtro de organização no corpo é a segunda trava.
create or replace function public.fn_resumo_webhooks_por_entrada(p_org uuid, p_desde timestamptz, p_ids uuid[])
returns table (
  webhook_source_id uuid,
  chamadas bigint,
  ultimo_outcome text,
  ultimo_motivo text,
  ultimo_em timestamptz
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with janela as (
    select c.id, c.webhook_source_id, c.outcome, c.reject_reason, c.received_at
      from public.webhook_lead_captures c
     where c.organization_id = p_org
       and c.webhook_source_id = any (p_ids)
       and c.received_at >= p_desde
  ),
  ultima as (
    select distinct on (j.webhook_source_id)
           j.webhook_source_id, j.outcome, j.reject_reason, j.received_at
      from janela j
     order by j.webhook_source_id, j.received_at desc, j.id desc
  )
  select u.webhook_source_id,
         (select count(*) from janela j where j.webhook_source_id = u.webhook_source_id)::bigint,
         u.outcome,
         u.reject_reason,
         u.received_at
    from ultima u;
$$;

revoke execute on function public.fn_resumo_webhooks_por_entrada(uuid, timestamptz, uuid[]) from public, anon;
grant execute on function public.fn_resumo_webhooks_por_entrada(uuid, timestamptz, uuid[]) to authenticated, service_role;

-- "Uso por tipo" do Jev: decisões, comparadas (os dois lados) e concordâncias por tarefa desde p_desde.
-- security invoker: a RLS de jev_observacoes (tenant + visibilidade por atendente) vale para quem chama.
create or replace function public.fn_jev_uso_no_mes(p_org uuid, p_desde timestamptz)
returns table (tarefa text, decisoes bigint, comparadas bigint, concordaram bigint)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select o.tarefa,
         count(*)::bigint,
         count(o.concordou)::bigint,
         (count(*) filter (where o.concordou is true))::bigint
    from public.jev_observacoes o
   where o.organization_id = p_org
     and o.created_at >= p_desde
   group by o.tarefa;
$$;

revoke execute on function public.fn_jev_uso_no_mes(uuid, timestamptz) from public, anon;
grant execute on function public.fn_jev_uso_no_mes(uuid, timestamptz) to authenticated, service_role;
