-- manifest: authenticated deixa de ler pelo PostgREST o custo em dólar (llm_calls.cost_cents e custo_estimado_cents, billing_token_consumo_diario.cost_cents_conhecido): SELECT de tabela vira SELECT por coluna das demais; o cliente só vê tokens
--
-- ---- dólar fora do alcance da organização no PostgREST (migration 1250, fork Hiperbold) ----
-- Auditoria de 09/12/2026 (M1/P3): o cliente é cobrado em TOKENS e nunca vê dólar (decisão do
-- dono). Pela anon key + JWT da sessão, `authenticated` lia direto pela REST, filtrado só pela RLS
-- da organização, llm_calls.cost_cents, llm_calls.custo_estimado_cents e
-- billing_token_consumo_diario.cost_cents_conhecido. Quem precisa do custo (painel da plataforma,
-- funções security definer da carteira) lê pelo service role.
--
-- Revogar só a COLUNA não faz nada enquanto existe SELECT na tabela inteira (o default ACL do
-- Supabase concede SELECT de tabela aos três papéis). Por isso: revoke de SELECT na tabela, e
-- grant de SELECT coluna a coluna das demais, montado do catálogo — idempotente, e as colunas que
-- existirem no banco do clone (inclusive acrescidas por apêndice anterior) seguem legíveis.
-- INSERT/UPDATE/DELETE não mudam. anon não ganha coluna nenhuma (a RLS já não lhe devolvia linha).
-- Coluna NOVA nessas tabelas nasce sem SELECT para authenticated: quem acrescentar coluna que a
-- tela leia pelo cliente da sessão concede o SELECT dela no mesmo apêndice.
do $$
declare
  v_tabela text;
  v_ocultas text[];
  v_colunas text;
  v_lista_oculta text;
begin
  foreach v_tabela in array array['llm_calls', 'billing_token_consumo_diario'] loop
    if to_regclass('public.' || v_tabela) is null then
      continue;
    end if;
    v_ocultas := case v_tabela
      when 'llm_calls' then array['cost_cents', 'custo_estimado_cents']
      else array['cost_cents_conhecido']
    end;
    select string_agg(quote_ident(c.column_name), ', ' order by c.ordinal_position)
      into v_colunas
      from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = v_tabela
        and c.column_name <> all (v_ocultas);
    execute format('revoke select on table public.%I from anon, authenticated', v_tabela);
    -- Grant de coluna antigo nas ocultas (de uma versão anterior deste bloco, ou manual) também sai.
    select string_agg(quote_ident(x), ', ') into v_lista_oculta from unnest(v_ocultas) x
      where exists (select 1 from information_schema.columns c
                    where c.table_schema = 'public' and c.table_name = v_tabela and c.column_name = x);
    if v_lista_oculta is not null then
      execute format('revoke select (%s) on table public.%I from anon, authenticated', v_lista_oculta, v_tabela);
    end if;
    if v_colunas is not null then
      execute format('grant select (%s) on table public.%I to authenticated', v_colunas, v_tabela);
    end if;
  end loop;
end
$$;

notify pgrst, 'reload schema';
