-- manifest: **Mensagem agendada que se repete (porte do oficial 1.126, #4431/#5175).** `scheduled_messages` (1017) passa a guardar a SÉRIE: `recorrencia` (nenhuma, diária, semanal, quinzenal, mensal, trimestral, semestral, anual ou a cada N dias), `intervalo_dias`, `inicio_local`/`termino_local` (hora de parede) e `tz`. A linha continua sendo uma só: `send_at` é a próxima ocorrência. A tabela nova `scheduled_message_envios` guarda o desfecho de cada ocorrência (enviada, falhou, cancelada), uma linha por (agendada, horário previsto). Envio único (`nenhuma`) fica como era. Leitura do histórico pela mesma régua da conversa; escrita só do servidor. Espelho no apêndice do `supabase/baseline.sql`.
--
-- O cron `mensagens-agendadas` (1017) continua o único que envia, pela MESMA porta do compositor
-- (opt-out, janela de horário do canal, espaçamento anti-ban, janela de 24h e modelo aprovado medidos
-- em CADA ocorrência). Depois de cada ocorrência ele grava o desfecho no histórico e devolve a série
-- a `agendada` com o próximo `send_at` (sem rajada: as ocorrências que passaram com o cron parado
-- não saem de uma vez). Opt-out, contato anonimizado, quem agendou sem acesso ou conversa apagada
-- encerram a série; falha de envio ou de janela pula só aquela vez.
--
-- O histórico não tem `contact_id` nem texto: o desfecho, o motivo legível (frase do sistema) e a
-- mensagem gerada (FK `messages`, que a cascata LGPD já redige). Apagar a agendada ou a conversa
-- apaga o histórico dela (cascade).
--
-- Reaplicável: `add column if not exists`, trocas de CHECK num bloco DO, `create ... if not exists`,
-- `drop policy if exists`.

alter table public.scheduled_messages
  add column if not exists recorrencia text not null default 'nenhuma',
  add column if not exists intervalo_dias integer,
  add column if not exists inicio_local text,
  add column if not exists termino_local text,
  add column if not exists tz text;

do $hb_1056_serie$
begin
  alter table public.scheduled_messages drop constraint if exists scheduled_messages_recorrencia_check;
  alter table public.scheduled_messages add constraint scheduled_messages_recorrencia_check
    check (recorrencia in ('nenhuma', 'diaria', 'semanal', 'quinzenal', 'mensal', 'trimestral', 'semestral', 'anual', 'a_cada_n_dias'));

  alter table public.scheduled_messages drop constraint if exists scheduled_messages_intervalo_check;
  alter table public.scheduled_messages add constraint scheduled_messages_intervalo_check
    check (
      (recorrencia = 'a_cada_n_dias' and intervalo_dias between 1 and 365)
      or (recorrencia <> 'a_cada_n_dias' and intervalo_dias is null)
    );

  alter table public.scheduled_messages drop constraint if exists scheduled_messages_serie_check;
  alter table public.scheduled_messages add constraint scheduled_messages_serie_check
    check (recorrencia = 'nenhuma' or (inicio_local is not null and length(btrim(coalesce(tz, ''))) > 0));
end
$hb_1056_serie$;

comment on column public.scheduled_messages.recorrencia is
  'Migration 1056 (fork Hiperbold): repetição da série. nenhuma = envio único (o caso da 1017). Na série, send_at é a PRÓXIMA ocorrência.';
comment on column public.scheduled_messages.inicio_local is
  'Migration 1056: início da série em hora de parede (YYYY-MM-DDTHH:MM) no fuso tz. As ocorrências são calculadas a partir dele (âncora), sem desvio.';
comment on column public.scheduled_messages.termino_local is
  'Migration 1056: último instante da série em hora de parede (YYYY-MM-DDTHH:MM). Nulo = sem término.';

create table if not exists public.scheduled_message_envios (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  scheduled_message_id uuid not null references public.scheduled_messages(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  prevista_para timestamptz not null,
  status text not null,
  motivo text,
  message_id uuid references public.messages(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint scheduled_message_envios_status_check check (status in ('enviada', 'falhou', 'cancelada'))
);

-- Uma linha por ocorrência: duas rodadas que fechassem a mesma ocorrência caem aqui (23505) em vez
-- de duplicar o histórico.
create unique index if not exists scheduled_message_envios_ocorrencia_unica
  on public.scheduled_message_envios (scheduled_message_id, prevista_para);
create index if not exists scheduled_message_envios_org_idx
  on public.scheduled_message_envios (organization_id, conversation_id, prevista_para desc);

alter table public.scheduled_message_envios enable row level security;

-- Mesma régua da linha da série (1017): a organização da linha E a conversa visível pela RLS dela.
drop policy if exists tenant_isolation_scheduled_message_envios_select on public.scheduled_message_envios;
create policy tenant_isolation_scheduled_message_envios_select on public.scheduled_message_envios
  for select to authenticated using (
    organization_id in (select public.fn_user_org_ids())
    and exists (
      select 1 from public.conversations c
       where c.id = scheduled_message_envios.conversation_id
    )
  );

revoke all on public.scheduled_message_envios from public, anon, authenticated, service_role;
grant select on public.scheduled_message_envios to authenticated;
grant select, insert, update, delete on public.scheduled_message_envios to service_role;

comment on table public.scheduled_message_envios is
  'Migration 1056 (fork Hiperbold): o desfecho de cada ocorrência de uma mensagem agendada que se repete. Escrita só pelo cron mensagens-agendadas (service role).';

notify pgrst, 'reload schema';
