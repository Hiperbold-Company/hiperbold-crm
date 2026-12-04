-- manifest: Catálogo por feed como módulo opcional de tabela (porte do oficial, migration 9382, #3587/#4179, ADR-0002): `catalog_products.id_externo` (texto, nulo) com índice único parcial `(organization_id, id_externo)` entra no núcleo, porque é a chave do casamento entre feed e catálogo e a provisionadora não pode alterar tabela do núcleo; `fn_catalogo_por_feed_provisionar()` cria `catalog_feed_sources` (uma fonte por organização: URL, formato json/csv, mapeamento, último resumo, falhas seguidas) só quando o módulo é instalado na instância. A tabela é só do servidor (RLS ligada, nada para anon nem authenticated): a URL costuma levar o token do sistema da revenda, e a tela a mostra mascarada abaixo de gerente. Idempotente; o apêndice do baseline leva a coluna e a função.
--
-- 1140 — Catálogo por feed (fork Hiperbold, Fase 17).
--
-- Porte adaptado da 9382 do oficial. Diferenças deliberadas:
--   - No oficial, `catalog_feed_sources` nasce no baseline para TODA instalação e a chave do módulo é
--     uma linha em `platform_config`. Aqui o módulo é de TABELA (ADR-0002, o padrão das cadências na
--     1063): a tabela nasce na provisionadora, quando quem administra a instância instala o módulo em
--     /admin/modulos. Desinstalado, a tabela não existe e nenhum cron sai para a internet.
--   - `catalog_products.id_externo` fica FORA da provisionadora: o molde da ADR-0002 reprova corpo de
--     provisionadora que altera tabela do núcleo. Coluna nula e índice parcial não pesam para quem não
--     usa o feed (NULL não entra no índice).
--   - No oficial a empresa toda LIA a linha da fonte pela RLS, inclusive a URL inteira com o token
--     da revenda. Aqui a tabela é só do servidor: a rota e a tela leem pelo service role, filtrando a
--     organização da sessão, e a máscara é aplicada no servidor (`lib/catalogo/fonte-do-feed.ts`).
--     Sem escrita por authenticated, a trava de suporte e a trava de módulo inativo não se aplicam.
-- Sem BEGIN/COMMIT (o runner já envolve em transação).

-- ─── O casamento (núcleo) ──────────────────────────────────────────────────
-- `codigo` é do DONO da loja (SKU digitado, planilha); o id do feed é do SISTEMA da revenda, e os
-- dois podem divergir. NULO = produto que não veio de feed (manual, planilha, Nuvemshop).
alter table public.catalog_products
  add column if not exists id_externo text;

create unique index if not exists catalog_products_org_id_externo_key
  on public.catalog_products (organization_id, id_externo)
  where id_externo is not null;

comment on column public.catalog_products.id_externo is
  'Identidade do produto no FEED da revenda (catálogo por feed, migration 1140). É a chave do casamento da sincronização: id externo igual = mesmo produto, atualiza em vez de criar. Nulo = produto que não veio de feed.';

-- A coluna nova só chega a `authenticated` (grant por coluna desde a 1068: o custo fica de fora)
-- recalculando a lista de colunas. Sem isto, a rota do feed, que lê e grava `id_externo` pela
-- sessão do gerente, receberia "permission denied" num banco atualizado pela cadeia.
select public.fn_catalogo_custo_so_para_gerente();

-- ─── A fonte (módulo) ──────────────────────────────────────────────────────
create or replace function public.fn_catalogo_por_feed_provisionar()
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
create table if not exists public.catalog_feed_sources (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  -- A guarda de SSRF é do código (lib/catalogo/feed-remoto.ts); o CHECK só recusa esquema que não
  -- é http(s).
  url text not null,
  -- 'json' | 'csv'. Vocabulário aberto (sem CHECK), como manda a doutrina de migrations.
  formato text not null default 'json',
  -- Campo do produto -> chave do item no feed. '{}' = os apelidos padrão de lib/catalogo/feed.ts.
  mapeamento jsonb not null default '{}'::jsonb,
  -- Desligar a fonte para a sincronização sem perder a configuração: o cron só lê ativo = true.
  ativo boolean not null default true,
  ultima_leitura_em timestamptz,
  ultimo_resumo jsonb,
  -- Zera na primeira rodada que dá certo; na 3ª falha seguida o cron abre aviso na Central.
  falhas_seguidas integer not null default 0,
  ultimo_erro text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint catalog_feed_sources_url_http check (url ~* '^https?://')
);

-- UMA fonte por organização: duas disputariam o mesmo produto com dois preços.
create unique index if not exists catalog_feed_sources_org_key
  on public.catalog_feed_sources (organization_id);

drop trigger if exists trg_catalog_feed_sources_updated_at on public.catalog_feed_sources;
create trigger trg_catalog_feed_sources_updated_at
  before update on public.catalog_feed_sources
  for each row execute function public.fn_set_updated_at();

comment on table public.catalog_feed_sources is
  'A fonte do catálogo por feed (módulo catalogo_por_feed, migration 1140): URL do feed da revenda, formato e mapeamento. UMA por organização. Só do servidor: a rota /api/v1/products/feed e o cron catalog-feed-sync leem e gravam pelo service role, filtrando organization_id. Nada é apagado do catálogo: item que sai do feed vira ativo = false.';

-- Sem policy: só o servidor (service_role) lê e grava. A URL costuma levar o token da revenda.
alter table public.catalog_feed_sources enable row level security;
-- Policy explícita que nega: documenta no catálogo que a tabela é só do servidor (sem grant, nem
-- chegaria a ser avaliada). Em duas linhas, pela conferência antiga do update.sh (#1906).
drop policy if exists catalog_feed_sources_so_servidor on public.catalog_feed_sources;
create policy catalog_feed_sources_so_servidor
  on public.catalog_feed_sources for select to authenticated using (false);
revoke all on public.catalog_feed_sources from anon, authenticated;
grant all on public.catalog_feed_sources to service_role;
end;
$f$;
revoke execute on function public.fn_catalogo_por_feed_provisionar() from public, anon, authenticated;
grant execute on function public.fn_catalogo_por_feed_provisionar() to service_role;

-- Quem já instalou recebe a versão nova da provisionadora reaplicada (create if not exists: no-op).
do $reaplicar$ begin
  if exists (select 1 from public.modulos_instalados where modulo = 'catalogo_por_feed') then
    perform public.fn_catalogo_por_feed_provisionar();
  end if;
end $reaplicar$;

notify pgrst, 'reload schema';
