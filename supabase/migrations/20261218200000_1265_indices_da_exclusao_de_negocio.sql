-- manifest: índices nas 11 chaves estrangeiras sem índice que a exclusão de um negócio percorre (crm_lead_activities.lead_id, messages.activity_id e mais 9): cada exclusão varria as tabelas inteiras e estourava o statement_timeout de 8 s do papel authenticated
--
-- O defeito. Apagar uma linha de `crm_leads` faz o Postgres procurar, em cada tabela que aponta para ela,
-- as linhas que apontam (`... where lead_id = $1`) para apagar, anular ou recusar. Sem índice que comece
-- pela coluna da chave, cada procura é uma varredura da tabela inteira. O índice que `crm_lead_activities`
-- tinha começa por `organization_id` e não serve a consulta da chave, que não leva organização. Medido em
-- produção em 18/12/2026: 1,3 s só para essa procura, com ~1,15 milhão de atividades.
--
-- Pior: cada atividade apagada em cascata faz a mesma procura em `messages.activity_id` (on delete set
-- null), também sem índice. Um negócio com N atividades varre `messages` N vezes. No banco de
-- desenvolvimento, `explain analyze delete from crm_leads ...` mostra a constraint
-- `messages_activity_id_fkey` com `calls=8` para um negócio de 8 atividades.
--
-- A rota de exclusão (`app/api/v1/leads/bulk`, ação `delete`) apaga com o papel `authenticated`, que tem
-- `statement_timeout = 8s`. Passou disso, o DELETE inteiro é desfeito e a tela recebe um erro genérico: o
-- "demora muito e às vezes não exclui de primeira".
--
-- `messages.activity_id` ganha índice PARCIAL (`where activity_id is not null`): a coluna quase sempre é
-- nula, e a consulta da chave (`$1 = activity_id`, operador estrito) implica o predicado, então o
-- planejador o usa. As demais são tabelas pequenas ou médias e ganham índice simples.
--
-- Sem `concurrently`: o runner envolve a migration em transação. Em banco grande, criar antes, à mão, com
-- `create index concurrently` e os MESMOS nomes; aqui o `if not exists` encontra e não faz nada.
-- Idempotente. Vigiado por `tests/invariants/exclusao-de-negocio-tem-indice-em-toda-chave.test.ts`.

create index if not exists idx_crm_lead_activities_lead_id
  on public.crm_lead_activities (lead_id);

create index if not exists idx_messages_activity_id
  on public.messages (activity_id) where activity_id is not null;

create index if not exists idx_agent_cases_lead_id
  on public.agent_cases (lead_id);

create index if not exists idx_demandas_lead_id
  on public.demandas (lead_id);

create index if not exists idx_ad_conversion_dispatches_lead_id
  on public.ad_conversion_dispatches (lead_id);

create index if not exists idx_automation_rodizio_atribuicoes_lead_id
  on public.automation_rodizio_atribuicoes (lead_id);

create index if not exists idx_prospecting_candidates_lead_id
  on public.prospecting_candidates (lead_id);

create index if not exists idx_ai_tag_suggestions_lead_id
  on public.ai_tag_suggestions (lead_id);

create index if not exists idx_lead_field_proposals_lead_id
  on public.lead_field_proposals (lead_id);

create index if not exists idx_lead_field_proposals_attachment_id
  on public.lead_field_proposals (attachment_id);

create index if not exists idx_crm_proposals_lead_id
  on public.crm_proposals (lead_id);

-- O índice único de `lead_id` é parcial (só `status = 'pending'`) e não
-- serve à cascata da chave estrangeira, que procura todas as linhas.
create index if not exists idx_crm_lead_reactivations_lead_id
  on public.crm_lead_reactivations (lead_id);
