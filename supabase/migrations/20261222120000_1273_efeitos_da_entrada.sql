-- manifest: **A mensagem recebida que caiu no meio, ou cujo efeito falhou, é retomada sem repetir (oficial #6301, ampliado a todos os canais).** Tabela nova `efeitos_da_entrada`: uma linha por mensagem recebida cujos efeitos (opt-out, negócio, pedido de resposta à IA) alguém começou a rodar; o INSERT é a reivindicação, `concluido_em` é o fim e `pendentes` diz o que falhou. O cron `webhook-replay` lê as linhas abertas e refaz só o que faltou. Deny-all (RLS sem policy, só `service_role`). As linhas são podadas pelo `webhook-log-retention`. Nenhum dado existente muda. Baseline idempotente.

create table if not exists public.efeitos_da_entrada (
  message_id uuid primary key references public.messages(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  iniciado_em timestamptz not null default now(),
  concluido_em timestamptz,
  -- Só quando os efeitos rodaram até o fim e algum falhou: quais refazer. Nulo com
  -- `concluido_em` nulo = a entrega caiu no meio, e não se sabe até onde foi.
  pendentes text[],
  tentativas integer not null default 0
);

comment on table public.efeitos_da_entrada is
  '1273: marca dos efeitos de uma mensagem recebida (opt-out, negócio, pedido de resposta à IA). A linha nasce quando alguém começa a rodá-los (o INSERT é a reivindicação) e concluido_em diz que terminaram. O webhook-replay refaz o que faltou sem repetir o que já saiu. Sem conteúdo da mensagem. Server-side only.';

create index if not exists efeitos_da_entrada_organization_id_idx
  on public.efeitos_da_entrada (organization_id);
create index if not exists efeitos_da_entrada_iniciado_em_idx
  on public.efeitos_da_entrada (iniciado_em);
create index if not exists efeitos_da_entrada_abertos_idx
  on public.efeitos_da_entrada (iniciado_em) where concluido_em is null;

-- Deny-all, como `automacao_avisos_enviados` (1271): RLS ligada, zero policies e nenhum
-- grant a anon/authenticated. Só o servidor grava e lê, filtrando organization_id.
alter table public.efeitos_da_entrada enable row level security;
revoke all on public.efeitos_da_entrada from public, anon, authenticated;
grant select, insert, update, delete on public.efeitos_da_entrada to service_role;

notify pgrst, 'reload schema';
