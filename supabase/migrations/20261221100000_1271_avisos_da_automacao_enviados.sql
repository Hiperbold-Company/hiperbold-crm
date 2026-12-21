-- manifest: **O aviso "Avisar atendente no WhatsApp" deixa de entrar no chat (D-261).** Tabela `automacao_avisos_enviados` guarda só impressões (sha256) do id da mensagem no WhatsApp e do conteúdo (destino + texto) de cada aviso enviado pela automação; a ingestão (Meta, UAZAPI, WAHA) as consulta antes de criar contato e descarta o eco na conexão que enviou e a entrada na conexão da atendente. Sem isso o aviso virava linha em `messages` com nome e telefone do lead, fora do alcance da anonimização. Server-side only (RLS sem policies, grants revogados de anon/authenticated), retenção de 2 dias podada no próprio envio. Espelho no apêndice do `supabase/baseline.sql`.

create table if not exists public.automacao_avisos_enviados (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  impressao text not null,
  tipo text not null check (tipo in ('id', 'conteudo')),
  channel_session_id uuid references public.channel_sessions(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (organization_id, impressao)
);

create index if not exists automacao_avisos_enviados_created_at_idx
  on public.automacao_avisos_enviados (organization_id, created_at);

comment on table public.automacao_avisos_enviados is
  '1271 (D-261): impressões sha256 dos avisos da ação "Avisar atendente no WhatsApp" (id da mensagem no WhatsApp e destino+texto), para a ingestão não gravar o aviso no chat. Sem telefone nem texto. Retenção de 2 dias. Server-side only.';

alter table public.automacao_avisos_enviados enable row level security;

-- Deny-all, como `meta_social_envios` (0987): RLS ligada, zero policies e nenhum
-- grant a anon/authenticated. Só o servidor grava e lê, filtrando organization_id.
revoke all on public.automacao_avisos_enviados from anon, authenticated;
grant select, insert, update, delete on public.automacao_avisos_enviados to service_role;

-- As travas do modo somente leitura do suporte alcançam a tabela nova.
do $f$ begin perform public.fn_aplicar_travas_de_suporte(); end $f$;

notify pgrst, 'reload schema';
