-- manifest: chave por conexão (channel_sessions.cria_negocio, padrão ligada): desligada, a conversa nova entra no chat mas não cria negócio no funil — para quem tem vários números e só alguns captam
--
-- ---- channel_sessions.cria_negocio (migration 1260) ----
alter table public.channel_sessions add column if not exists cria_negocio boolean not null default true;

comment on column public.channel_sessions.cria_negocio is
  'Se false, mensagem nova por esta conexão entra no chat (contato, conversa, opt-out, IA) mas não cria negócio no funil. Padrão true (migration 1260).';
