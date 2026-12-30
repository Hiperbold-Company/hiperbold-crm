-- manifest: Catálogo do WhatsApp como módulo opcional de tabela (ADR-0002): fn_catalogo_do_whatsapp_provisionar() cria catalog_whatsapp_sources (de qual conexão o catálogo é lido, uma por organização, e o desfecho da última leitura) só quando o módulo é instalado na instância. Só do servidor, com a conexão presa à mesma organização pela chave composta. Nenhuma coluna do núcleo muda: os produtos usam origem = 'whatsapp', id_externo (1140) e fotos_origem (1141)
--
-- Espelha a 1140 (catálogo por feed). A loja segue cadastrando no WhatsApp Business; o CRM só lê o catálogo do
-- número conectado e mantém `catalog_products`. `origem` é vocabulário aberto, sem CHECK (0204).
-- Idempotente e sem BEGIN/COMMIT (o runner já envolve em transação).

create or replace function public.fn_catalogo_do_whatsapp_provisionar()
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
create table if not exists public.catalog_whatsapp_sources (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  -- A conexão cujo catálogo é lido. A chave composta garante no banco que ela é da MESMA organização.
  channel_session_id uuid not null,
  -- O número (só dígitos) cujo catálogo foi lido: a mesma conexão pode ser reconectada em OUTRO número.
  numero_lido text not null,
  -- Desligar mantém a linha: é ela que diz de qual número vieram os produtos `origem = 'whatsapp'`.
  ativo boolean not null default true,
  ultima_leitura_em timestamptz,
  ultimo_resumo jsonb,
  -- Zera na primeira rodada que dá certo; na 3ª falha seguida o cron abre aviso na Central.
  falhas_seguidas integer not null default 0,
  ultimo_erro text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint catalog_whatsapp_sources_conexao_fkey
    foreign key (organization_id, channel_session_id)
    references public.channel_sessions (organization_id, id) on delete cascade
);

-- UMA fonte por organização. O índice da chave da conexão serve ao cascade.
create unique index if not exists catalog_whatsapp_sources_org_key
  on public.catalog_whatsapp_sources (organization_id);
create index if not exists catalog_whatsapp_sources_conexao_idx
  on public.catalog_whatsapp_sources (organization_id, channel_session_id);

drop trigger if exists trg_catalog_whatsapp_sources_updated_at on public.catalog_whatsapp_sources;
create trigger trg_catalog_whatsapp_sources_updated_at
  before update on public.catalog_whatsapp_sources
  for each row execute function public.fn_set_updated_at();

comment on table public.catalog_whatsapp_sources is
  'A fonte do catálogo do WhatsApp (módulo catalogo_do_whatsapp, migration 1320): de qual conexão o catálogo é lido e o desfecho da última leitura. UMA por organização. Só do servidor: a rota /api/v1/products/whatsapp-catalog e o cron catalog-whatsapp-sync leem e gravam pelo service role, filtrando organization_id. Nada é apagado do catálogo: produto que sai do WhatsApp vira ativo = false.';

-- Só o servidor (service_role) lê e grava; a policy que nega documenta isso no catálogo do banco.
alter table public.catalog_whatsapp_sources enable row level security;
drop policy if exists catalog_whatsapp_sources_so_servidor on public.catalog_whatsapp_sources;
create policy catalog_whatsapp_sources_so_servidor
  on public.catalog_whatsapp_sources for select to authenticated using (false);
revoke all on public.catalog_whatsapp_sources from anon, authenticated;
grant all on public.catalog_whatsapp_sources to service_role;
end;
$f$;
revoke execute on function public.fn_catalogo_do_whatsapp_provisionar() from public, anon, authenticated;
grant execute on function public.fn_catalogo_do_whatsapp_provisionar() to service_role;

-- Quem já instalou recebe a versão nova da provisionadora reaplicada (create if not exists: no-op).
do $reaplicar$ begin
  if exists (select 1 from public.modulos_instalados where modulo = 'catalogo_do_whatsapp') then
    perform public.fn_catalogo_do_whatsapp_provisionar();
  end if;
end $reaplicar$;

notify pgrst, 'reload schema';
