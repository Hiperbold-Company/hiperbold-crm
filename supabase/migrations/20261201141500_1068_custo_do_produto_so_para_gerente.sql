-- manifest: **O custo do produto (`catalog_products.custo_cents`) sai do alcance do papel `authenticated` no banco: SELECT, INSERT e UPDATE passam a ser concedidos coluna a coluna, todas MENOS o custo, recalculados do catálogo por `fn_catalogo_custo_so_para_gerente()`.** Antes, um atendente lia o custo pelo PostgREST com a anon key + o JWT dele, mesmo com a rota e a tela cortando a coluna. Gerente lê e grava o custo pelas rotas, com o client de serviço depois da checagem de papel. Prova em `tests/invariants/custo-do-produto-so-para-gerente.test.ts`.
-- 1068 — O custo do produto só para gerente, também no banco.
--
-- ## O que estava aberto
--
-- A regra de produto: o custo do produto é margem, e só gerente ou acima o vê. A rota
-- (`app/api/v1/products`) e a tela (`app/app/products`) já cortavam `custo_cents` para papel
-- abaixo de gerente — mas a policy de leitura é da ORGANIZAÇÃO inteira (o atendente PRECISA ler
-- o catálogo para atender) e `authenticated` tinha SELECT de TABELA. Um atendente logado, com o
-- client do navegador, rodava `from('catalog_products').select('codigo,custo_cents')` e lia o
-- custo do catálogo inteiro. Policy de linha não corta coluna: o corte é no PRIVILÉGIO.
--
-- ## O conserto
--
-- `authenticated` perde SELECT, INSERT e UPDATE de TABELA e os recebe COLUNA A COLUNA, em todas
-- as colunas menos `custo_cents`. O gerente continua vendo e gravando o custo: as rotas que leem
-- ou gravam o custo checam o papel no servidor e então usam o client de serviço, sempre com
-- `organization_id` da sessão. INSERT e UPDATE do custo também saem de `authenticated` porque
-- quem grava o custo é a rota, e uma escrita com `returning` do custo pediria SELECT dele.
-- DELETE fica de TABELA, como estava — e é ele que mantém `fn_aplicar_travas_de_suporte` (0274)
-- enxergando a tabela como gravável (ela mede `has_table_privilege`, que grant de coluna não
-- satisfaz), com as três travas restritivas do suporte no lugar.
--
-- ## Por que uma função que recalcula, e não uma lista fixa (molde da 0261)
--
-- Revogar SELECT de TABELA deixa INVISÍVEL toda coluna que não estiver na lista de grants. Com
-- lista fixa, a próxima coluna que alguém acrescentar ao catálogo sumiria da tela do atendente
-- (42501 no primeiro `select` que a pedir) sem ninguém notar no PR. A função lê as colunas do
-- catálogo (`pg_attribute`) e concede todas menos o custo; quem acrescentar coluna chama a função
-- na própria migration, e o `update.sh` cura sozinho porque o baseline a chama no FIM do arquivo,
-- depois de toda `alter table catalog_products add column` (a `fotos`, da 0390, está DEPOIS da
-- varredura de anon — chamar a função antes dela deixaria `fotos` sem grant numa instalação nova).
-- O revoke de TABELA também tira os grants de coluna antigos (o Postgres revoga os de coluna
-- junto), então reaplicar não acumula nem devolve o custo — inclusive depois do
-- `grant select, insert, update, delete … to authenticated` do bloco da 0204, que o update
-- reaplica e que esta chamada desfaz no mesmo run.
--
-- Não é `security definer`: só quem aplica o schema (o dono da tabela) a chama. EXECUTE sai das
-- duas origens e dos papéis que o default ACL do Supabase alcança.
--
-- Realtime: `catalog_products` não está em `supabase_realtime` (medido no invariante).
-- Idempotente: `create or replace` + revoke/grant recalculados.

create or replace function public.fn_catalogo_custo_so_para_gerente()
returns void
language plpgsql
set search_path = public, pg_temp
as $f$
declare
  v_colunas text;
begin
  if to_regclass('public.catalog_products') is null or to_regrole('authenticated') is null then
    return;
  end if;

  select string_agg(quote_ident(a.attname), ', ' order by a.attnum)
    into v_colunas
    from pg_attribute a
   where a.attrelid = 'public.catalog_products'::regclass
     and a.attnum > 0
     and not a.attisdropped
     and a.attname <> 'custo_cents';

  execute 'revoke select, insert, update on public.catalog_products from authenticated';
  execute format(
    'grant select (%1$s), insert (%1$s), update (%1$s) on public.catalog_products to authenticated',
    v_colunas
  );
end
$f$;

revoke execute on function public.fn_catalogo_custo_so_para_gerente() from public, anon, authenticated, service_role;

select public.fn_catalogo_custo_so_para_gerente();

notify pgrst, 'reload schema';
