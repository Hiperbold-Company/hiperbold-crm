-- manifest: **Log geral de e-mails enviados (fork Hiperbold, 01/12/2026).** Tabela `email_send_log` (organização opcional, tipo aberto, destinatário mascarado, status enviado/falhou, código de erro, provedor), RLS ligada sem policy e só o service role com acesso; alimenta a lista e os KPIs de /admin/email. Espelho no apêndice do `supabase/baseline.sql`.
--
-- `kind` é vocabulário ABERTO (sem CHECK): as constantes vivem em lib/email/log-de-envio.ts. Idempotente.

create table if not exists public.email_send_log (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete set null,
  kind text not null default 'outro',
  to_masked text not null,
  status text not null,
  error_code text,
  provider text,
  created_at timestamptz not null default now(),
  constraint email_send_log_status_valido check (status in ('enviado', 'falhou')),
  constraint email_send_log_kind_tamanho check (char_length(kind) between 1 and 60),
  constraint email_send_log_to_masked_tamanho check (char_length(to_masked) <= 200),
  constraint email_send_log_error_code_tamanho check (error_code is null or char_length(error_code) <= 60)
);

create index if not exists idx_email_send_log_created_at on public.email_send_log (created_at desc, id desc);

alter table public.email_send_log enable row level security;

revoke all on public.email_send_log from public, anon, authenticated, service_role;
grant select, insert, delete on public.email_send_log to service_role;

comment on table public.email_send_log is
  'Migration 1033 (fork Hiperbold): registro dos e-mails enviados pelo sistema (lib/email/roteador.ts). Sem endereço completo e sem corpo (LGPD): só o destinatário mascarado. Só o service role toca a tabela; o administrador da instalação lê em /admin/email. Linhas com mais de 90 dias saem no cron data-retention.';
