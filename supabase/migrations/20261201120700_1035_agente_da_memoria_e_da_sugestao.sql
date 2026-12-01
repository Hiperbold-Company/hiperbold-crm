-- manifest: **Agente na Memória e nas Sugestões da IA (fork Hiperbold, 01/12/2026).** `org_memory_entries.agent_id` (agente que sugeriu o aprendizado) e `lead_state.next_action_agent_id` (agente que escreveu a próxima ação em análise), ambos `uuid null references ai_agents(id) on delete set null`, mais índices parciais. Alimenta a coluna "Agente" das telas Memória e Sugestões da IA. Espelho no apêndice do `supabase/baseline.sql`.
--
-- Por que colunas novas: nenhuma das duas tabelas guardava o agente (a memória só tem `source`, a próxima ação só
-- o texto e o `next_action_seq`), e o `api_audit_log` não é lido por nenhuma das telas. O escritor passa a gravar
-- o agente; `null` = linha de pessoa, do flywheel, ou anterior a esta migration (a tela mostra "—").
--
-- Sem backfill: não há vínculo confiável no que já existe. A memória sugerida pelo agente nasceu sem run, e a
-- próxima ação mora no estado do CONTATO (que o atendimento de vários agentes reescreve). Adivinhar o agente por
-- `conversations.active_ai_agent_id` atribuiria a sugestão ao agente errado em parte dos casos; "—" é honesto.
--
-- `on delete set null`: apagar o agente não pode apagar o aprendizado nem a sugestão.
-- Idempotente (if not exists); a coluna nula sem default é só catálogo, sem reescrita de tabela.

alter table public.org_memory_entries
  add column if not exists agent_id uuid null references public.ai_agents(id) on delete set null;

alter table public.lead_state
  add column if not exists next_action_agent_id uuid null references public.ai_agents(id) on delete set null;

create index if not exists idx_org_memory_entries_agent
  on public.org_memory_entries (agent_id) where agent_id is not null;

create index if not exists idx_lead_state_next_action_agent
  on public.lead_state (next_action_agent_id) where next_action_agent_id is not null;

comment on column public.org_memory_entries.agent_id is
  '1035: agente de IA que sugeriu o aprendizado (source = agent). Nulo: pessoa, flywheel ou anterior à 1035.';
comment on column public.lead_state.next_action_agent_id is
  '1035: agente de IA que escreveu a next_action atual (muda a cada reescrita, junto de next_action_seq). Nulo: anterior à 1035 ou sem agente.';
