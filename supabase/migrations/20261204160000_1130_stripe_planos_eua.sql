-- manifest: planos da Hiperbold pela Stripe para empresas dos EUA (D-253): preço em USD por plano, assinatura Stripe no mesmo billing_contracts do Asaas, cliente e eventos da Stripe deny-all, aplicação idempotente do webhook
--
-- Empresas com país US assinam pela Stripe (Checkout hospedado, USD); o resto
-- segue no Asaas. A Stripe alimenta o MESMO modelo de assinatura que o Asaas
-- (billing_contracts + billing_payments), para que a tela de plano, o bloqueio,
-- a régua e os tokens funcionem igual: atraso, suspensão e cancelamento seguem
-- decididos por fn_billing_conferir_vencimento a partir de current_period_end,
-- grace_days e cancel_at_period_end.
--
-- Idempotente; sem BEGIN/COMMIT (o runner envolve em transação).

-- ── 1. Preço em USD por plano (vazio até o dono do produto decidir) ──
alter table public.billing_plans add column if not exists price_monthly_usd_cents integer;
alter table public.billing_plans add column if not exists price_semiannual_usd_cents integer;
alter table public.billing_plans add column if not exists price_yearly_usd_cents integer;

alter table public.billing_plans drop constraint if exists billing_plans_precos_usd_positivos;
alter table public.billing_plans add constraint billing_plans_precos_usd_positivos check (
  (price_monthly_usd_cents is null or price_monthly_usd_cents > 0)
  and (price_semiannual_usd_cents is null or price_semiannual_usd_cents > 0)
  and (price_yearly_usd_cents is null or price_yearly_usd_cents > 0)
);

comment on column public.billing_plans.price_monthly_usd_cents is
  '1130: preço mensal em centavos de dólar, cobrado pela Stripe das empresas dos EUA. Nulo = o plano não está à venda em USD nesse ciclo (a tela diz isso). Editado no admin (/admin/sistema/cobranca); a assinatura já criada na Stripe mantém o preço com que foi criada.';

-- ── 2. billing_contracts: a assinatura da Stripe no mesmo contrato ──
alter table public.billing_contracts add column if not exists stripe_subscription_id text;
alter table public.billing_contracts add column if not exists stripe_assinatura_encerrada_em timestamptz;

create unique index if not exists billing_contracts_stripe_subscription_id_unique
  on public.billing_contracts (stripe_subscription_id)
  where stripe_subscription_id is not null;

alter table public.billing_contracts drop constraint if exists billing_contracts_stripe_subscription_id_formato;
alter table public.billing_contracts add constraint billing_contracts_stripe_subscription_id_formato check (
  stripe_subscription_id is null or stripe_subscription_id ~ '^sub_[A-Za-z0-9]{1,128}$'
);

alter table public.billing_contracts drop constraint if exists billing_contracts_gateway_check;
alter table public.billing_contracts add constraint billing_contracts_gateway_check check (
  gateway is null or gateway in ('asaas', 'stripe')
);

comment on column public.billing_contracts.stripe_subscription_id is
  '1130: id da assinatura da Stripe (empresas dos EUA). Gravado por fn_billing_stripe_aplicar_evento, nunca pela tela.';
comment on column public.billing_contracts.stripe_assinatura_encerrada_em is
  '1130: gravado quando a Stripe confirma customer.subscription.deleted. Nulo com stripe_subscription_id preenchido = assinatura viva cobrando, e o contrato não pode ser apagado (trg_billing_protege_assinatura_stripe).';

-- Mesmo racional de fn_billing_protege_assinatura_asaas (0909, decisão 22):
-- raise exception, NUNCA return null, para abortar inclusive a cascata de
-- apagar a organização com uma assinatura da Stripe ainda cobrando.
create or replace function public.fn_billing_protege_assinatura_stripe()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.stripe_subscription_id is not null and old.stripe_assinatura_encerrada_em is null then
    raise exception 'billing_cancele_na_stripe_antes' using errcode = '22023';
  end if;
  return old;
end;
$$;

revoke execute on function public.fn_billing_protege_assinatura_stripe() from public, anon, authenticated;
grant execute on function public.fn_billing_protege_assinatura_stripe() to service_role;

drop trigger if exists trg_billing_protege_assinatura_stripe on public.billing_contracts;
create trigger trg_billing_protege_assinatura_stripe
  before delete on public.billing_contracts
  for each row execute function public.fn_billing_protege_assinatura_stripe();

-- ── 3. billing_payments: fatura da Stripe e moeda ──
alter table public.billing_payments add column if not exists stripe_invoice_id text;
alter table public.billing_payments add column if not exists currency text not null default 'BRL';

create unique index if not exists billing_payments_stripe_invoice_id_unique
  on public.billing_payments (stripe_invoice_id)
  where stripe_invoice_id is not null;

alter table public.billing_payments drop constraint if exists billing_payments_currency_check;
alter table public.billing_payments add constraint billing_payments_currency_check check (currency in ('BRL', 'USD'));

alter table public.billing_payments drop constraint if exists billing_payments_origem_check;
alter table public.billing_payments add constraint billing_payments_origem_check check (origem in ('manual', 'asaas', 'stripe'));

comment on column public.billing_payments.currency is
  '1130: moeda de gross_cents (ISO-4217). BRL em todo pagamento manual e do Asaas; USD nos da Stripe (empresas dos EUA).';

-- ── 4. billing_stripe_clientes: organização <-> customer da Stripe ──
create table if not exists public.billing_stripe_clientes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  modo text not null,
  stripe_customer_id text not null,
  criado_por uuid,
  created_at timestamptz not null default now(),
  constraint billing_stripe_clientes_modo_check check (modo in ('teste', 'producao')),
  constraint billing_stripe_clientes_customer_formato check (stripe_customer_id ~ '^cus_[A-Za-z0-9]{1,64}$'),
  constraint billing_stripe_clientes_org_modo_unique unique (organization_id, modo),
  constraint billing_stripe_clientes_modo_customer_unique unique (modo, stripe_customer_id)
);

comment on table public.billing_stripe_clientes is
  '1130: vínculo organização <-> customer da Stripe dos planos (empresas dos EUA), criado pelo servidor ANTES da Checkout Session. É contra ele que o webhook confere a organização do metadata. Nunca guarda nome, e-mail nem endereço do pagador. Deny-all (mesmo desenho de billing_customers): escrita só por fn_billing_stripe_vincular_cliente.';

alter table public.billing_stripe_clientes enable row level security;
revoke all on public.billing_stripe_clientes from anon, authenticated;
grant select on public.billing_stripe_clientes to service_role;
revoke insert, update, delete, truncate on public.billing_stripe_clientes from service_role;

-- ── 5. billing_stripe_eventos: o recibo de cada evento APLICADO ──
create table if not exists public.billing_stripe_eventos (
  event_id text primary key,
  tipo text not null,
  modo text not null,
  organization_id uuid references public.organizations(id) on delete set null,
  resultado text not null,
  recebido_em timestamptz not null default now(),
  constraint billing_stripe_eventos_event_id_formato check (event_id ~ '^evt_[A-Za-z0-9]{1,128}$'),
  constraint billing_stripe_eventos_modo_check check (modo in ('teste', 'producao'))
);

comment on table public.billing_stripe_eventos is
  '1130: um evento da Stripe dos planos por linha, gravado na MESMA transação que o aplica (fn_billing_stripe_aplicar_evento): se a aplicação falha, a linha não existe e a reentrega da Stripe tenta de novo. organization_id nulo quando o evento não casou com nenhuma organização. Deny-all.';

alter table public.billing_stripe_eventos enable row level security;
revoke all on public.billing_stripe_eventos from anon, authenticated;
grant select on public.billing_stripe_eventos to service_role;
revoke insert, update, delete, truncate on public.billing_stripe_eventos from service_role;

-- ── 6. fn_billing_stripe_vincular_cliente ──
create or replace function public.fn_billing_stripe_vincular_cliente(
  p_org uuid,
  p_modo text,
  p_customer text,
  p_actor uuid
)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_existente text;
begin
  if p_modo not in ('teste', 'producao') then
    raise exception 'billing_modo_invalido' using errcode = '22023';
  end if;
  if p_customer is null or p_customer !~ '^cus_[A-Za-z0-9]{1,64}$' then
    raise exception 'billing_customer_invalido' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('billing_stripe_cliente:' || p_org::text, 0));

  select stripe_customer_id into v_existente
    from public.billing_stripe_clientes
   where organization_id = p_org and modo = p_modo;
  if found then
    return v_existente;
  end if;

  insert into public.billing_stripe_clientes (organization_id, modo, stripe_customer_id, criado_por)
  values (p_org, p_modo, p_customer, p_actor);
  return p_customer;
end;
$$;

comment on function public.fn_billing_stripe_vincular_cliente(uuid, text, text, uuid) is
  '1130: grava o customer da Stripe da organização (um por modo). Já existindo, devolve o gravado e não troca: quem chama usa o devolvido. O mesmo customer em duas organizações é recusado pelo único (modo, stripe_customer_id).';

revoke execute on function public.fn_billing_stripe_vincular_cliente(uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.fn_billing_stripe_vincular_cliente(uuid, text, text, uuid) to service_role;

-- ── 7. fn_billing_stripe_aplicar_evento ──
--
-- p_dados é montado pelo SERVIDOR depois de conferir a assinatura do webhook
-- e reler a assinatura na Stripe: organization_id (do metadata criado pelo
-- servidor), customer, subscription, cancel_at_period_end, periodo_inicio e
-- periodo_fim (epoch, do item da assinatura), plan_id, ciclo e, no
-- invoice.paid, invoice_id, valor_cents e moeda.
create or replace function public.fn_billing_stripe_aplicar_evento(
  p_event_id text,
  p_tipo text,
  p_modo text,
  p_dados jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid;
  v_customer text := nullif(p_dados->>'customer', '');
  v_sub text := nullif(p_dados->>'subscription', '');
  v_cancel boolean := coalesce((p_dados->>'cancel_at_period_end')::boolean, false);
  v_customer_local text;
  v_contract record;
  v_plano record;
  v_resultado text;
  v_alarme text;
  v_inicio timestamptz;
  v_fim timestamptz;
  v_novo_fim timestamptz;
  v_novo_status text;
  v_invoice text;
  v_valor bigint;
  v_ciclo text;
  v_plan_id uuid;
  v_payment uuid;
  v_plano_existe boolean := false;
begin
  if p_modo not in ('teste', 'producao') then
    raise exception 'billing_modo_invalido' using errcode = '22023';
  end if;
  if p_event_id is null or p_event_id !~ '^evt_[A-Za-z0-9]{1,128}$' then
    raise exception 'billing_event_id_invalido' using errcode = '22023';
  end if;

  -- Recibo primeiro, na MESMA transação: repetido sai sem efeito; falha
  -- depois daqui desfaz o recibo junto.
  insert into public.billing_stripe_eventos (event_id, tipo, modo, resultado)
  values (p_event_id, coalesce(nullif(p_tipo, ''), 'desconhecido'), p_modo, 'processando')
  on conflict (event_id) do nothing;
  if not found then
    return jsonb_build_object('resultado', 'repetido', 'organization_id', null);
  end if;

  begin
    v_org := nullif(p_dados->>'organization_id', '')::uuid;
  exception when others then
    v_org := null;
  end;

  if p_tipo not in (
    'checkout.session.completed', 'invoice.paid', 'invoice.payment_failed',
    'customer.subscription.updated', 'customer.subscription.deleted'
  ) then
    v_resultado := 'ignorado';
  elsif v_org is null or v_customer is null then
    v_resultado := 'sem_vinculo';
    v_org := null;
  else
    -- A organização do metadata só vale se o customer do evento for o que o
    -- servidor gravou para ela.
    select stripe_customer_id into v_customer_local
      from public.billing_stripe_clientes
     where organization_id = v_org and modo = p_modo;
    if v_customer_local is distinct from v_customer then
      v_resultado := 'sem_vinculo';
      v_org := null;
    end if;
  end if;

  if v_resultado is null then
    perform pg_advisory_xact_lock(hashtextextended('billing:' || v_org::text, 0));
    perform pg_advisory_xact_lock(hashtextextended('billing_assinatura:' || v_org::text, 0));

    select * into v_contract from public.billing_contracts where organization_id = v_org for update;
    if not found then
      v_resultado := 'sem_vinculo';
    end if;
  end if;

  -- Outra assinatura viva no mesmo contrato (do Asaas, ou outra da Stripe) não é sobrescrita.
  if v_resultado is null and v_sub is not null and p_tipo in ('checkout.session.completed', 'invoice.paid') then
    if v_contract.asaas_subscription_id is not null and v_contract.asaas_assinatura_encerrada_em is null then
      v_resultado := 'divergente';
      v_alarme := 'assinatura_duplicada';
    elsif v_contract.stripe_subscription_id is not null
      and v_contract.stripe_assinatura_encerrada_em is null
      and v_contract.stripe_subscription_id is distinct from v_sub then
      v_resultado := 'divergente';
      v_alarme := 'assinatura_duplicada';
    end if;
  end if;

  if v_resultado is null and p_tipo = 'checkout.session.completed' then
    if v_sub is null then
      v_resultado := 'ignorado';
    elsif v_contract.stripe_subscription_id = v_sub and v_contract.stripe_assinatura_encerrada_em is null then
      v_resultado := 'ja_aplicado';
    else
      update public.billing_contracts
         set stripe_subscription_id = v_sub,
             stripe_assinatura_encerrada_em = null
       where id = v_contract.id;
      v_resultado := 'aplicado';
    end if;
  end if;

  if v_resultado is null and p_tipo = 'invoice.paid' then
    v_invoice := nullif(p_dados->>'invoice_id', '');
    v_valor := nullif(p_dados->>'valor_cents', '')::bigint;
    v_ciclo := nullif(p_dados->>'ciclo', '');
    begin
      v_plan_id := nullif(p_dados->>'plan_id', '')::uuid;
    exception when others then
      v_plan_id := null;
    end;
    select * into v_plano from public.billing_plans where id = v_plan_id;
    v_plano_existe := found;

    if v_invoice is null or v_invoice !~ '^in_[A-Za-z0-9]{1,128}$' or v_sub is null then
      v_resultado := 'ignorado';
    elsif coalesce(v_valor, 0) <= 0 or upper(coalesce(p_dados->>'moeda', '')) <> 'USD' then
      -- Fatura zerada (cupom de 100%, teste) ou em outra moeda nunca concede.
      v_resultado := 'ignorado';
      v_alarme := 'fatura_sem_valor_em_usd';
    elsif not v_plano_existe or v_ciclo is null or v_ciclo not in ('monthly', 'semiannual', 'yearly') then
      v_resultado := 'divergente';
      v_alarme := 'plano_ou_ciclo_desconhecido';
    elsif exists (select 1 from public.billing_payments where stripe_invoice_id = v_invoice) then
      v_resultado := 'ja_aplicado';
    else
      v_inicio := to_timestamp((p_dados->>'periodo_inicio')::double precision);
      -- Fim EXCLUSIVO na convenção do contrato: 00:00 de São Paulo do dia
      -- seguinte ao último dia pago (o dia em que o período da Stripe acaba).
      -- Dá a folga até a Stripe cobrar a renovação, sem falso atraso.
      v_fim := (((to_timestamp((p_dados->>'periodo_fim')::double precision) at time zone 'America/Sao_Paulo')::date + 1)::timestamp)
        at time zone 'America/Sao_Paulo';
      if v_inicio is null or v_fim is null or v_fim <= v_inicio then
        raise exception 'billing_periodo_invalido' using errcode = '22023';
      end if;

      insert into public.billing_payments (
        organization_id, contract_id, stripe_invoice_id, gross_cents, currency, status, paid_at,
        billing_period_start, billing_period_end, chave, nota, criado_por, origem, order_id
      ) values (
        v_org, v_contract.id, v_invoice, v_valor, 'USD', 'RECEIVED', now(),
        v_inicio, v_fim, md5('HC:stripe:inv:' || v_invoice)::uuid, 'Stripe: assinatura', null, 'stripe', null
      )
      returning id into v_payment;

      v_novo_fim := greatest(v_contract.current_period_end, v_fim);
      v_novo_status := case when v_novo_fim > now() then 'ativa' else v_contract.status end;

      update public.billing_contracts
         set plan_id = v_plan_id,
             cycle = v_ciclo,
             gateway = 'stripe',
             stripe_subscription_id = v_sub,
             stripe_assinatura_encerrada_em = null,
             cancel_at_period_end = v_cancel,
             current_period_start = greatest(
               coalesce(v_contract.current_period_start, least(v_inicio, now())),
               least(v_inicio, now())
             ),
             current_period_end = v_novo_fim,
             status = v_novo_status
       where id = v_contract.id;

      if v_contract.status <> v_novo_status then
        insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
        values (v_org, v_contract.id, 'estado', v_contract.status, v_novo_status, 'stripe_invoice_paid', null);
      end if;
      insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
      values (v_org, v_contract.id, 'periodo', v_contract.current_period_end::text, v_novo_fim::text, 'stripe_invoice_paid', null);
      if v_contract.plan_id is distinct from v_plan_id then
        insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
        values (v_org, v_contract.id, 'plano', v_contract.plan_id::text, v_plan_id::text, 'stripe_invoice_paid', null);
      end if;
      if v_contract.cancel_at_period_end is distinct from v_cancel then
        insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
        values (v_org, v_contract.id, 'cancelar_no_fim', v_contract.cancel_at_period_end::text, v_cancel::text, 'stripe_invoice_paid', null);
      end if;

      if v_contract.status = 'cancelada' and v_novo_status = 'ativa' then
        perform public.fn_billing_asaas_devolver_carencia(v_org, v_contract.id);
      end if;

      v_resultado := 'aplicado';
    end if;
  end if;

  if v_resultado is null and p_tipo = 'invoice.payment_failed' then
    -- O atraso é o do conferidor (mesma regra do Asaas): marca assim que o
    -- período pago acaba; antes disso, o cliente segue com o que pagou.
    perform public.fn_billing_conferir_vencimento(v_org);
    v_resultado := 'aplicado';
  end if;

  if v_resultado is null and p_tipo in ('customer.subscription.updated', 'customer.subscription.deleted') then
    if v_sub is null or v_contract.stripe_subscription_id is distinct from v_sub then
      v_resultado := 'sem_vinculo';
    elsif p_tipo = 'customer.subscription.deleted' then
      update public.billing_contracts
         set cancel_at_period_end = true,
             stripe_assinatura_encerrada_em = coalesce(v_contract.stripe_assinatura_encerrada_em, now())
       where id = v_contract.id;
      if not coalesce(v_contract.cancel_at_period_end, false) then
        insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
        values (v_org, v_contract.id, 'cancelar_no_fim', 'false', 'true', 'stripe_sub_deletada', null);
      end if;
      v_resultado := 'aplicado';
    elsif coalesce(v_contract.cancel_at_period_end, false) = v_cancel then
      v_resultado := 'ja_aplicado';
    else
      update public.billing_contracts set cancel_at_period_end = v_cancel where id = v_contract.id;
      insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
      values (v_org, v_contract.id, 'cancelar_no_fim', (not v_cancel)::text, v_cancel::text, 'stripe_sub_atualizada', null);
      v_resultado := 'aplicado';
    end if;
  end if;

  update public.billing_stripe_eventos
     set resultado = v_resultado,
         organization_id = v_org
   where event_id = p_event_id;

  return jsonb_build_object('resultado', v_resultado, 'organization_id', v_org, 'alarme', v_alarme, 'payment_id', v_payment);
end;
$$;

comment on function public.fn_billing_stripe_aplicar_evento(text, text, text, jsonb) is
  '1130: aplica um evento da Stripe dos planos (empresas dos EUA) no mesmo billing_contracts do Asaas. Recibo em billing_stripe_eventos na mesma transação (repetido = sem efeito; falha = sem recibo, a Stripe reentrega). A organização do metadata só vale com o customer gravado em billing_stripe_clientes. invoice.paid grava billing_payments (USD, único por stripe_invoice_id) e estende o período com greatest(), fim exclusivo 00:00 de São Paulo do dia seguinte; invoice.payment_failed chama fn_billing_conferir_vencimento; subscription.updated sincroniza cancel_at_period_end; subscription.deleted liga cancel_at_period_end e grava stripe_assinatura_encerrada_em. Outra assinatura viva (Asaas ou Stripe) no contrato: divergente, nada muda.';

revoke execute on function public.fn_billing_stripe_aplicar_evento(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.fn_billing_stripe_aplicar_evento(text, text, text, jsonb) to service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'agent_worker') then
    execute 'revoke all on public.billing_stripe_clientes, public.billing_stripe_eventos from agent_worker';
    execute 'revoke execute on function public.fn_billing_stripe_vincular_cliente(uuid, text, text, uuid), public.fn_billing_stripe_aplicar_evento(text, text, text, jsonb), public.fn_billing_protege_assinatura_stripe() from agent_worker';
  end if;
end
$$;
