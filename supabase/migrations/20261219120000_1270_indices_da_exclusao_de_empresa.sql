-- manifest: **Excluir uma empresa (ou um contato) deixa de varrer o histórico inteiro a cada linha apagada.** Sete chaves estrangeiras do caminho da exclusão não tinham índice; para cada contato apagado o banco lia `crm_lead_activities` inteira, e a exclusão de uma empresa com 238 contatos passava do limite de 8 s da API e falhava. Índices parciais (`is not null`), que servem à consulta da chave. Espelho no apêndice do `supabase/baseline.sql`.
--
-- Complementa a 1265, que cobriu o caminho de um negócio. Em base grande, criar antes com
-- `create index concurrently` e os mesmos nomes: aqui o `if not exists` encontra e não faz nada.

create index if not exists idx_crm_lead_activities_contact_id
  on public.crm_lead_activities (contact_id) where contact_id is not null;

create index if not exists idx_crm_lead_activities_actor_agent_id
  on public.crm_lead_activities (actor_agent_id) where actor_agent_id is not null;

create index if not exists idx_crm_leads_contact_id
  on public.crm_leads (contact_id) where contact_id is not null;

create index if not exists idx_contacts_is_merged_into
  on public.contacts (is_merged_into) where is_merged_into is not null;

create index if not exists idx_contacts_person_id
  on public.contacts (person_id) where person_id is not null;

create index if not exists idx_messages_demanda_id
  on public.messages (demanda_id) where demanda_id is not null;

create index if not exists idx_webhook_events_log_channel_session_id
  on public.webhook_events_log (channel_session_id) where channel_session_id is not null;
