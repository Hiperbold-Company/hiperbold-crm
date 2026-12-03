-- manifest: **Nome do aparelho no push (fork Hiperbold, 01/12/2026).** `push_subscriptions.user_agent` (text, nulo) guarda o navegador/aparelho que fez a inscrição, para a lista "Aparelhos conectados" de App no celular mostrar "Chrome no Android". Linhas antigas ficam nulas e aparecem como "Aparelho sem nome".
--
-- Só uma coluna anulável, sem default: o PUT /api/v1/notifications/push passa a gravá-la (truncada a 300 caracteres).
-- `created_at` e `updated_at` já existem na tabela. A RLS não muda (a própria linha). Idempotente.

alter table public.push_subscriptions
  add column if not exists user_agent text;

comment on column public.push_subscriptions.user_agent is
  '1036: User-Agent do navegador que fez a inscrição (até 300 caracteres), só para rotular o aparelho na tela App no celular. Nulo em inscrição anterior à 1036.';

notify pgrst, 'reload schema';
