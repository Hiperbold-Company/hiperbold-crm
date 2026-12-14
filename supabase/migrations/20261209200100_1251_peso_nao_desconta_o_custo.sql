-- manifest: o peso por propósito multiplica só os tokens ponderados; a parte do custo real do débito da carteira conta sempre inteira (garantia estrita de 3M tokens ≤ US$ 3, embedding passa a debitar pelo custo)
--
-- ---- o peso por propósito não desconta o custo real (migration 1251, fork Hiperbold) ----
-- Auditoria de 09/12/2026 (B2): na 1245 o peso por propósito multiplicava as DUAS partes do débito,
-- e a garantia "N tokens de franquia nunca custam mais que N / 1.000.000 dólares" deixava de valer
-- para todo propósito com peso abaixo de 100 (o embedding, peso 0, saía de graça mesmo custando).
-- Agora o peso multiplica só os tokens ponderados (que já chegam ponderados a esta função); a parte
-- do custo conta sempre inteira: ceil(cost_cents * fn_billing_tokens_da_franquia_por_usd() / 100).
-- Consequência deliberada: o embedding (peso 0) passa a debitar pelo custo (US$ 0,02 por milhão no
-- text-embedding-3-small), e não mais zero.
--
-- A assinatura de 3 argumentos fica (o terceiro, sem efeito no cálculo): mudá-la criaria a
-- sobrecarga ambígua que o cabeçalho da 1245 descreve, e fn_billing_debitar_chamada e
-- fn_billing_debitos_pendentes (as duas que a chamam) herdam a regra sem serem recriadas.
-- Espelho em TypeScript: tokensDoCusto (lib/billing/tokens/franquia.ts).
create or replace function public.fn_billing_debito_da_chamada(
  p_ponderado bigint,
  p_cost_cents numeric,
  p_peso_proposito int default 100
)
returns bigint
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select greatest(
    coalesce(p_ponderado, 0),
    case
      when p_cost_cents is null or p_cost_cents <= 0 then 0
      else ceil(p_cost_cents * public.fn_billing_tokens_da_franquia_por_usd()::numeric / 100)::bigint
    end
  )
$$;

comment on function public.fn_billing_debito_da_chamada(bigint, numeric, int) is
  '1245/1251: débito da carteira de uma chamada da chave da instalação: o maior entre os tokens ponderados (o peso por propósito já aplicado) e ceil(cost_cents * fn_billing_tokens_da_franquia_por_usd() / 100). O custo conta inteiro, qualquer que seja o peso do propósito (p_peso_proposito fica na assinatura, sem efeito). Régua única de fn_billing_debitar_chamada e fn_billing_debitos_pendentes.';

revoke execute on function public.fn_billing_debito_da_chamada(bigint, numeric, int) from public, anon, authenticated;
grant execute on function public.fn_billing_debito_da_chamada(bigint, numeric, int) to service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'agent_worker') then
    execute 'revoke execute on function public.fn_billing_debito_da_chamada(bigint, numeric, int) from agent_worker';
  end if;
end
$$;

notify pgrst, 'reload schema';
