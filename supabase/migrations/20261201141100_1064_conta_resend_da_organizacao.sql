-- manifest: **Conta Resend da empresa (fork Hiperbold, porte da 0795 do oficial).** Tabela `organization_resend_accounts` (uma linha por organização) com a chave da Resend CIFRADA (AES-256-GCM com dado adicional preso à organização), os 4 últimos caracteres e o endereço de remetente do domínio verificado; RLS ligada SEM policy, nada para anon/authenticated e só CRUD explícito para o service role. Serve à ação de automação "Enviar e-mail"; sem conta, o envio segue pelo transporte da instalação. Espelho idêntico no apêndice do `supabase/baseline.sql`.
-- 1064 — CONTA RESEND DA ORGANIZAÇÃO.
--
-- A empresa conecta a conta Resend DELA em Configurações › Organização. A chave
-- mora cifrada pela aplicação (`lib/crypto/aes_gcm.ts`, forma com contexto: o
-- aad é `organization_resend_accounts:<organization_id>`, então a cifra de uma
-- empresa copiada para a linha de outra não decifra). A tela só recebe
-- `from_email` e `api_key_last4`, lidos pelo servidor com o service role.
--
-- Tabela própria, e não `organizations.settings`: `settings` é jsonb lido por
-- vários `select("settings")` de tela, e uma chave ali vazaria no primeiro
-- payload. RLS sem policy deixa a tabela fora do client de sessão.
-- Idempotente: `create table if not exists`, `enable row level security` e os
-- `revoke`/`grant` repetem sem erro.
create table if not exists public.organization_resend_accounts (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  api_key_ciphertext bytea not null,
  api_key_iv bytea not null,
  api_key_tag bytea not null,
  api_key_last4 text not null,
  from_email text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.organization_resend_accounts enable row level security;

revoke all on public.organization_resend_accounts from public, anon, authenticated;
revoke all on public.organization_resend_accounts from service_role;
grant select, insert, update, delete on public.organization_resend_accounts to service_role;

comment on table public.organization_resend_accounts is
  'Migration 1064 (fork Hiperbold): conta Resend da empresa para a ação de automação "Enviar e-mail". Chave cifrada (AES-256-GCM, aad preso à organização); a tela vê só from_email e api_key_last4. Sem policy: só o service role toca a tabela. Não guarda dado de titular.';
