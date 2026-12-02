-- manifest: **Reserva atômica do intervalo "não repetir para o mesmo contato por N horas" das regras automáticas.** Tabela `automation_rule_contact_window_claims` (organização, regra, contato, janela = floor(epoch / N h)), só do servidor (RLS sem policy, revoke de anon/authenticated, service_role com tudo), com índice único como árbitro: dois drenos simultâneos do mesmo contato na mesma janela não executam os dois. A leitura das execuções das últimas N horas continua sendo a régua; esta é a barreira da corrida. Prova em `tests/invariants/automation-window-claims-so-servidor.test.ts`.
-- 1059 — a reserva do intervalo por contato (regras automáticas, `repetir_apos_horas`).
--
-- A chave de `automation_rule_contact_claims` (0740) não se solta — é isso que faz "uma vez por
-- contato" valer —, então não serve ao intervalo, que precisa soltar quando a janela passa. Aqui a
-- chave leva a JANELA (`floor(epoch / N horas)`): quem insere executa, quem recebe lista vazia
-- (`on conflict do nothing`) não executa e registra o bloqueio. `on delete cascade` nas pontas, como
-- a 0740: é a chave de uma decisão, não auditoria. Idempotente.

create table if not exists public.automation_rule_contact_window_claims (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rule_id uuid not null references public.automation_rules(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  janela bigint not null,
  event_id uuid references public.event_log(id) on delete set null,
  created_at timestamptz not null default now()
);

create unique index if not exists uq_automation_rule_contact_window_claims_chave
  on public.automation_rule_contact_window_claims (organization_id, rule_id, contact_id, janela);

alter table public.automation_rule_contact_window_claims enable row level security;

comment on table public.automation_rule_contact_window_claims is
  'Reserva da chave (organization_id, rule_id, contact_id, janela) para a opção "não repetir para o mesmo contato por N horas". janela = floor(epoch / (N*3600)). O motor insere ANTES de executar: quem insere executa, quem recebe lista vazia não executa. Só o servidor (service_role) lê e grava.';

revoke all on public.automation_rule_contact_window_claims from public, anon, authenticated;
grant  all on public.automation_rule_contact_window_claims to service_role;
