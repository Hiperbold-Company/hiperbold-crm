-- manifest: **Coexistência do canal oficial e o histórico do app WhatsApp Business (fork Hiperbold, D-172).** `channel_sessions.meta_coexistencia` (boolean, default false) marca o número que continua no app WhatsApp Business: é ela que impede o `POST /register`, que tiraria o número do app; a sessão do PostgREST (anon/authenticated) não a grava nem a muda (gatilho INVOKER próprio, 42501). Tabela `meta_historico_lotes`: a captura DURÁVEL de cada lote do webhook `history` (a Meta manda capturar antes de processar, e a sincronização só pode ser pedida uma vez), processada depois pelo cron `meta-history-import`; RLS ligada e nenhum acesso de anon/authenticated (só o servidor). Idempotente; apêndice igual no `baseline.sql`.

-- ---- coexistência do canal oficial e o histórico do app (migration 1090, fork Hiperbold, D-172) ----
--
-- ─── 1. A marca de coexistência ────────────────────────────────────────────────
--
-- Número em COEXISTÊNCIA é o mesmo número no app WhatsApp Business e na Cloud API. A Meta é
-- explícita: no onboarding de usuário do app o registro (`POST /{phone_number_id}/register`) é
-- pulado, porque o número já está registrado — registrar o leva inteiro para a API e o tira do app.
-- O Cadastro Incorporado grava a marca quando a Meta devolve `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`;
-- a rota de registro recusa quando ela está ligada (ou quando a Meta diz `is_on_biz_app` na hora).
--
-- Quem grava é o servidor (cliente de serviço). A sessão do PostgREST não pode ligar nem desligar a
-- marca: desligá-la abriria o caminho do registro que tira o número do app. Gatilho próprio e pequeno,
-- no molde de `fn_channel_sessions_trava_roteamento_do_webhook` (1080-1082), para não reescrever aquele.
-- SECURITY INVOKER de propósito: `current_user` é quem escreve; service_role e a conexão direta passam.

alter table public.channel_sessions
  add column if not exists meta_coexistencia boolean not null default false;

comment on column public.channel_sessions.meta_coexistencia is
  'true = o número desta conexão oficial continua no app WhatsApp Business (coexistência): o CRM nunca o registra (POST /register o tiraria do app). Gravada pelo servidor no Cadastro Incorporado; a sessão do PostgREST não a muda. Migration 1090 (D-172).';

create or replace function public.fn_channel_sessions_trava_coexistencia()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.meta_coexistencia then
      raise exception 'a coexistência do número só pode ser gravada pelo servidor' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.meta_coexistencia is distinct from old.meta_coexistencia then
    raise exception 'a coexistência do número só pode ser gravada pelo servidor' using errcode = '42501';
  end if;

  return new;
end;
$$;

comment on function public.fn_channel_sessions_trava_coexistencia() is
  '1090 (D-172): recusa à sessão do PostgREST (current_user anon/authenticated) inserir channel_sessions com meta_coexistencia = true ou mudar meta_coexistencia. SECURITY INVOKER de propósito: service_role, a conexão direta e as funções security definer passam. errcode 42501, mensagem fixa.';

revoke execute on function public.fn_channel_sessions_trava_coexistencia() from public, anon, authenticated;

drop trigger if exists trg_channel_sessions_trava_coexistencia on public.channel_sessions;
create trigger trg_channel_sessions_trava_coexistencia
  before insert or update of meta_coexistencia
  on public.channel_sessions
  for each row
  execute function public.fn_channel_sessions_trava_coexistencia();

-- ─── 2. A captura durável do histórico do app ─────────────────────────────────
--
-- A Meta entrega o histórico (até 180 dias de conversas 1:1) no webhook `history`, em lotes que
-- podem ter milhares de mensagens, e manda capturar primeiro e processar depois. A sincronização só
-- pode ser pedida UMA vez, em até 24 h: lote perdido não volta. Por isso a rota do webhook só INSERE
-- o lote aqui (falha = 5xx, a Meta reentrega) e o cron `meta-history-import` processa em rodadas.
--
-- `payload` é o `value` cru do change e carrega conversa de cliente: a rodada o esvazia quando o
-- lote termina (sobra o resumo em `resultado`, só contagens). Tabela só do servidor: RLS ligada, sem
-- policy e sem grant para anon/authenticated — nenhum membro lê o lote cru.
--
-- `organization_id` e `channel_session_id` vêm do TOKEN do caminho do webhook, nunca do corpo; a FK
-- composta prende a sessão à mesma organização. `trava_ate` é a reivindicação da rodada (update
-- condicional): duas rodadas simultâneas não processam o mesmo lote.

create table if not exists public.meta_historico_lotes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  channel_session_id uuid not null,
  phone_number_id text,
  payload jsonb not null,
  recebido_em timestamptz not null default now(),
  processado_em timestamptz,
  tentativas int not null default 0,
  erro text,
  trava_ate timestamptz,
  resultado jsonb,
  constraint meta_historico_lotes_sessao_fk
    foreign key (organization_id, channel_session_id)
    references public.channel_sessions (organization_id, id) on delete cascade
);

comment on table public.meta_historico_lotes is
  'Lotes do webhook history (histórico do app WhatsApp Business, coexistência) capturados para o cron meta-history-import processar. Só do servidor. Migration 1090 (D-172).';

create index if not exists meta_historico_lotes_pendentes_idx
  on public.meta_historico_lotes (recebido_em)
  where processado_em is null;
create index if not exists meta_historico_lotes_org_idx
  on public.meta_historico_lotes (organization_id, recebido_em desc);

alter table public.meta_historico_lotes enable row level security;
revoke all on public.meta_historico_lotes from public, anon, authenticated;
grant all on public.meta_historico_lotes to service_role;

notify pgrst, 'reload schema';
