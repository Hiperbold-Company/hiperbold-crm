-- manifest: sessão de checkout da Stripe dos planos gravada (billing_stripe_sessoes_checkout, deny-all) por fn_billing_stripe_registrar_sessao_checkout, que relê a trava e o país sob billing_assinatura:<org>; fn_billing_impedimento_de_troca_de_gateway passa a contar a sessão não expirada (checkout_stripe_aberto), e a troca de país só segue depois de expirá-la na Stripe (fn_billing_stripe_sessoes_checkout_abertas, fn_billing_stripe_encerrar_sessao_checkout)
--
-- 1268 (D-254). A trava olhava assinatura viva, período pago e pedido do Asaas, mas não a Checkout
-- Session da Stripe, que não era gravada e segue pagável por 31 a 41 min. Abrir o checkout (US), voltar,
-- trocar o país para BR, pagar o Pix do Asaas e concluir a Stripe em outra aba cobrava duas vezes (o plano
-- não era concedido em dobro: o segundo pagamento virava divergente/assinatura_duplicada, mas o dinheiro
-- entrava e a assinatura da Stripe seguia renovando).
--
-- Idempotente: create table/index if not exists, create or replace function, revoke/grant repetíveis.
-- Sem BEGIN/COMMIT (o runner envolve em transação).

-- ── 1. A sessão de checkout da Stripe aberta, uma linha por sessão ──
create table if not exists public.billing_stripe_sessoes_checkout (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  modo text not null,
  stripe_session_id text not null,
  expira_em timestamptz not null,
  encerrada_em timestamptz,
  criado_por uuid,
  created_at timestamptz not null default now(),
  constraint billing_stripe_sessoes_checkout_modo_check check (modo in ('teste', 'producao')),
  constraint billing_stripe_sessoes_checkout_id_formato check (stripe_session_id ~ '^cs_(test|live)_[A-Za-z0-9]{1,250}$'),
  constraint billing_stripe_sessoes_checkout_sessao_unique unique (stripe_session_id)
);

create index if not exists billing_stripe_sessoes_checkout_abertas_idx
  on public.billing_stripe_sessoes_checkout (organization_id, expira_em)
  where encerrada_em is null;

comment on table public.billing_stripe_sessoes_checkout is
  '1268 (D-254): a Checkout Session da Stripe dos planos criada pelo servidor, com o expires_at que o servidor mandou (31 a 41 min). Enquanto não expira e não é encerrada, a sessão continua pagável, e fn_billing_impedimento_de_troca_de_gateway a conta (checkout_stripe_aberto): trocar o país só depois de expirá-la na Stripe. Escrita só por fn_billing_stripe_registrar_sessao_checkout e fn_billing_stripe_encerrar_sessao_checkout. Deny-all.';

alter table public.billing_stripe_sessoes_checkout enable row level security;
revoke all on public.billing_stripe_sessoes_checkout from anon, authenticated, service_role;
grant select on public.billing_stripe_sessoes_checkout to service_role;

-- ── 2. A trava conta a sessão viva ──
--
-- Redefinição da ÚLTIMA versão (1130), idêntica salvo o último teste: a sessão
-- de checkout da Stripe ainda não expirada nem encerrada. Fica por ÚLTIMO de
-- propósito: `checkout_stripe_aberto` quer dizer "só a sessão impede", e o
-- checkout da Stripe (mesmo gateway) segue aceitando abrir outra.
create or replace function public.fn_billing_impedimento_de_troca_de_gateway(p_org uuid)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_contract record;
begin
  select stripe_subscription_id, stripe_assinatura_encerrada_em, asaas_subscription_id, asaas_assinatura_encerrada_em
    into v_contract
    from public.billing_contracts
   where organization_id = p_org;
  if found and (
    (v_contract.stripe_subscription_id is not null and v_contract.stripe_assinatura_encerrada_em is null)
    or (v_contract.asaas_subscription_id is not null and v_contract.asaas_assinatura_encerrada_em is null)
  ) then
    return 'assinatura_viva';
  end if;
  if public.fn_billing_periodo_pago_vigente(p_org) then
    return 'periodo_pago_vigente';
  end if;
  if exists (select 1 from public.fn_billing_pedidos_de_assinatura_em_aberto(p_org := p_org)) then
    return 'pedido_de_assinatura_aberto';
  end if;
  if exists (
    select 1 from public.billing_stripe_sessoes_checkout s
     where s.organization_id = p_org
       and s.encerrada_em is null
       and s.expira_em > now()
  ) then
    return 'checkout_stripe_aberto';
  end if;
  return null;
end;
$$;

comment on function public.fn_billing_impedimento_de_troca_de_gateway(uuid) is
  '1130, redefinida na 1268 (D-254): assinatura_viva (Stripe ou Asaas sem marcador de encerramento), periodo_pago_vigente (fn_billing_periodo_pago_vigente), pedido_de_assinatura_aberto (fn_billing_pedidos_de_assinatura_em_aberto) ou, por último, checkout_stripe_aberto (sessão de billing_stripe_sessoes_checkout sem encerrada_em e com expira_em no futuro); nulo quando nada impede. Lida pela troca de país (que expira a sessão na Stripe antes de recusar) e pelo checkout da Stripe (que ignora checkout_stripe_aberto).';

revoke execute on function public.fn_billing_impedimento_de_troca_de_gateway(uuid) from public, anon, authenticated;
grant execute on function public.fn_billing_impedimento_de_troca_de_gateway(uuid) to service_role;

-- ── 3. Verificar e gravar numa chamada só, sob billing_assinatura:<org> ──
--
-- O id da sessão só existe depois do POST à Stripe: o servidor cria a sessão e
-- chama esta função antes de devolver a URL. Sob a mesma trava do webhook da
-- Stripe e do pedido do Asaas, ela relê a trava (menos a própria sessão
-- aberta) e o país; recusa devolve o código e não grava, e o servidor expira a
-- sessão recém-criada. Repetir a mesma sessão (mesma chave de idempotência,
-- mesma janela) devolve 'registrada' sem duplicar.
create or replace function public.fn_billing_stripe_registrar_sessao_checkout(
  p_org uuid,
  p_modo text,
  p_sessao text,
  p_expira_em timestamptz,
  p_actor uuid
)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_impedimento text;
  v_pais text;
  v_dono uuid;
begin
  if p_org is null then
    raise exception 'billing_org_invalida' using errcode = '22023';
  end if;
  if p_modo is null or p_modo not in ('teste', 'producao') then
    raise exception 'billing_modo_invalido' using errcode = '22023';
  end if;
  if p_sessao is null or p_sessao !~ '^cs_(test|live)_[A-Za-z0-9]{1,250}$' then
    raise exception 'billing_sessao_invalida' using errcode = '22023';
  end if;
  if p_expira_em is null then
    raise exception 'billing_expiracao_invalida' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('billing_assinatura:' || p_org::text, 0));

  v_impedimento := public.fn_billing_impedimento_de_troca_de_gateway(p_org);
  if v_impedimento is not null and v_impedimento <> 'checkout_stripe_aberto' then
    return v_impedimento;
  end if;

  -- Sem assinatura viva (garantido acima), quem decide o gateway é o país: só US paga pela Stripe.
  select upper(btrim(coalesce(country, ''))) into v_pais from public.organizations where id = p_org;
  if not found then
    raise exception 'billing_org_invalida' using errcode = '22023';
  end if;
  if v_pais <> 'US' then
    return 'provedor_diferente';
  end if;

  insert into public.billing_stripe_sessoes_checkout (organization_id, modo, stripe_session_id, expira_em, criado_por)
  values (p_org, p_modo, p_sessao, p_expira_em, p_actor)
  on conflict (stripe_session_id) do nothing;

  select organization_id into v_dono from public.billing_stripe_sessoes_checkout where stripe_session_id = p_sessao;
  if v_dono is distinct from p_org then
    raise exception 'billing_sessao_de_outra_organizacao' using errcode = '22023';
  end if;
  return 'registrada';
end;
$$;

comment on function public.fn_billing_stripe_registrar_sessao_checkout(uuid, text, text, timestamptz, uuid) is
  '1268 (D-254): sob pg_advisory_xact_lock(billing_assinatura:<org>), relê fn_billing_impedimento_de_troca_de_gateway (ignorando checkout_stripe_aberto) e o país (só US); recusa devolve o código (assinatura_viva, periodo_pago_vigente, pedido_de_assinatura_aberto, provedor_diferente) sem gravar. Senão grava a sessão em billing_stripe_sessoes_checkout (idempotente pelo id) e devolve registrada. Sessão gravada para outra organização: 22023. Pública: só service_role.';

revoke execute on function public.fn_billing_stripe_registrar_sessao_checkout(uuid, text, text, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.fn_billing_stripe_registrar_sessao_checkout(uuid, text, text, timestamptz, uuid) to service_role;

-- ── 4. As sessões abertas da organização (o relógio do banco, o mesmo da trava) ──
create or replace function public.fn_billing_stripe_sessoes_checkout_abertas(p_org uuid)
returns table (stripe_session_id text, modo text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select s.stripe_session_id, s.modo
    from public.billing_stripe_sessoes_checkout s
   where s.organization_id = p_org
     and s.encerrada_em is null
     and s.expira_em > now()
   order by s.created_at;
$$;

comment on function public.fn_billing_stripe_sessoes_checkout_abertas(uuid) is
  '1268 (D-254): as sessões de checkout da Stripe que a trava conta (sem encerrada_em, expira_em no futuro), para a troca de país expirá-las na Stripe. Pública: só service_role.';

revoke execute on function public.fn_billing_stripe_sessoes_checkout_abertas(uuid) from public, anon, authenticated;
grant execute on function public.fn_billing_stripe_sessoes_checkout_abertas(uuid) to service_role;

-- ── 5. Encerrar a sessão depois de a Stripe confirmar que expirou ──
create or replace function public.fn_billing_stripe_encerrar_sessao_checkout(p_org uuid, p_sessao text)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if p_org is null or p_sessao is null then
    raise exception 'billing_sessao_invalida' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('billing_assinatura:' || p_org::text, 0));
  update public.billing_stripe_sessoes_checkout
     set encerrada_em = now()
   where organization_id = p_org
     and stripe_session_id = p_sessao
     and encerrada_em is null;
  return found;
end;
$$;

comment on function public.fn_billing_stripe_encerrar_sessao_checkout(uuid, text) is
  '1268 (D-254): marca encerrada_em na sessão da organização, sob billing_assinatura:<org>. Chamada SÓ depois de a Stripe confirmar a sessão expirada (POST /v1/checkout/sessions/{id}/expire). Idempotente: devolve false quando não havia sessão aberta com esse id. Pública: só service_role.';

revoke execute on function public.fn_billing_stripe_encerrar_sessao_checkout(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_billing_stripe_encerrar_sessao_checkout(uuid, text) to service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'agent_worker') then
    execute 'revoke all on public.billing_stripe_sessoes_checkout from agent_worker';
    execute 'revoke execute on function public.fn_billing_stripe_registrar_sessao_checkout(uuid, text, text, timestamptz, uuid), public.fn_billing_stripe_sessoes_checkout_abertas(uuid), public.fn_billing_stripe_encerrar_sessao_checkout(uuid, text) from agent_worker';
  end if;
end
$$;
