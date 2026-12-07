-- manifest: planos da Hiperbold pela Stripe para empresas dos EUA (D-253): preço em USD por plano, assinatura Stripe no mesmo billing_contracts do Asaas, cliente e eventos da Stripe deny-all, aplicação idempotente do webhook; pedido de assinatura pelo Asaas recusado para quem é da Stripe; fatura ou checkout de assinatura encerrada vira recibo ignorado com motivo; evento com livemode divergente é recusado sem recibo; troca de plano com período pago vigente e Stripe viva no pagamento do Asaas viram divergente; renovação só com billing_reason subscription_cycle e pagamento já aplicado da mesma assinatura (billing_payments.stripe_subscription_id), sem estorno, e abaixo do menor entre o preço em USD do ciclo e o último pagamento da assinatura vira divergente; charge.refunded total e charge.dispute.closed perdida gravam o estorno ligado ao pagamento e, quando o pagamento sustenta o período vigente, cortam o plano como o Asaas (D-086, corte comum em fn_billing_cortar_contrato_por_estorno) e pedem o cancelamento da assinatura na Stripe pela aplicação (billing_contracts.stripe_cancelamento_pedido_em); parcial, disputa aberta e disputa ganha só alarmam; reembolso ou disputa antes do pagamento da fatura sai sem recibo para a Stripe reentregar; o pedido guarda o evento de origem (só a reentrega dele cancela de novo), invoice.paid aplicado limpa o pedido, corte que falha ainda pede o cancelamento, e a conciliação da aplicação refaz o cancelamento pendente em qualquer status do contrato, com a fila pela última tentativa que falhou (fn_billing_stripe_cancelamentos_pendentes, fn_billing_stripe_marcar_cancelamento_feito, fn_billing_stripe_registrar_falha_de_cancelamento); reembolso ou disputa de fatura cujo invoice.paid saiu divergente, ignorado ou sem contrato vira recibo ignorado (fatura_nao_aplicada, billing_stripe_eventos.stripe_invoice_id)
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

-- O pedido de cancelamento da assinatura na Stripe, gravado pelo corte do
-- estorno total (D-086). O banco nunca chama a Stripe: a aplicação lê o pedido
-- (cancelar_assinatura no retorno de fn_billing_stripe_aplicar_evento) e faz o
-- DELETE /subscriptions/{id}. Pendente = preenchido com
-- stripe_assinatura_encerrada_em nulo; quem fecha é o customer.subscription.deleted.
alter table public.billing_contracts add column if not exists stripe_cancelamento_pedido_em timestamptz;

comment on column public.billing_contracts.stripe_cancelamento_pedido_em is
  '1130 (D-086): quando o estorno total (charge.refunded ou disputa perdida) do pagamento do período vigente pediu o cancelamento da assinatura na Stripe (também quando o corte falhou). Pendente enquanto stripe_assinatura_encerrada_em for nulo; a aplicação executa o cancelamento (DELETE /subscriptions/{id}) e o customer.subscription.deleted ou a conciliação (fn_billing_stripe_marcar_cancelamento_feito) fecha. Limpo quando o contrato passa a outra assinatura e quando um invoice.paid é aplicado depois do pedido (o cliente pagou de novo).';

-- A origem do pedido: o evento (charge.refunded ou charge.dispute.closed) que o
-- gravou. Só a reentrega DESSE evento devolve cancelar_assinatura de novo; a
-- reentrega de outro evento nunca cancela a assinatura.
alter table public.billing_contracts add column if not exists stripe_cancelamento_evento_id text;

comment on column public.billing_contracts.stripe_cancelamento_evento_id is
  '1130 (D-086): o event_id da Stripe que gravou stripe_cancelamento_pedido_em. No repetido, só a reentrega deste evento devolve cancelar_assinatura. Limpo junto com o pedido.';

-- As tentativas da conciliação que falharam (assinatura que não se lê, DELETE
-- recusado): a fila anda pela última tentativa (nulos primeiro), então uma
-- assinatura que nunca se lê não trava as outras, e o alarme sai uma vez só,
-- na falha que completa a série (a aplicação decide quantas).
alter table public.billing_contracts add column if not exists stripe_cancelamento_tentativas integer not null default 0;
alter table public.billing_contracts add column if not exists stripe_cancelamento_ultima_tentativa_em timestamptz;

comment on column public.billing_contracts.stripe_cancelamento_tentativas is
  '1130 (D-086): falhas seguidas da conciliação ao cancelar na Stripe a assinatura do pedido pendente (fn_billing_stripe_registrar_falha_de_cancelamento). Zerada quando um pedido novo é gravado ou o pedido é limpo.';
comment on column public.billing_contracts.stripe_cancelamento_ultima_tentativa_em is
  '1130 (D-086): quando a última tentativa da conciliação falhou. A fila de fn_billing_stripe_cancelamentos_pendentes anda por ela (nulos primeiro). Limpa com o pedido.';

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
-- A assinatura da Stripe da fatura paga: é por ela que a renovação prova que a
-- COMPRA dessa mesma assinatura já foi aplicada (fn_billing_stripe_aplicar_evento).
alter table public.billing_payments add column if not exists stripe_subscription_id text;

alter table public.billing_payments drop constraint if exists billing_payments_stripe_subscription_id_formato;
alter table public.billing_payments add constraint billing_payments_stripe_subscription_id_formato check (
  stripe_subscription_id is null or stripe_subscription_id ~ '^sub_[A-Za-z0-9]{1,128}$'
);

create index if not exists billing_payments_org_stripe_subscription_idx
  on public.billing_payments (organization_id, stripe_subscription_id)
  where stripe_subscription_id is not null;

alter table public.billing_payments add column if not exists stripe_motivo_da_fatura text;

alter table public.billing_payments drop constraint if exists billing_payments_stripe_motivo_da_fatura_tamanho;
alter table public.billing_payments add constraint billing_payments_stripe_motivo_da_fatura_tamanho check (
  stripe_motivo_da_fatura is null or length(stripe_motivo_da_fatura) <= 100
);

comment on column public.billing_payments.stripe_motivo_da_fatura is
  '1130: billing_reason da fatura da Stripe paga (subscription_create, subscription_cycle, ...). Só pagamento de subscription_create ou subscription_cycle prova a compra e serve de piso para a renovação.';

comment on column public.billing_payments.stripe_subscription_id is
  '1130: assinatura da Stripe da fatura paga (sub_...). Gravado só por fn_billing_stripe_aplicar_evento. A renovação só é renovação com um pagamento Stripe já aplicado da mesma assinatura.';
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
revoke all on public.billing_stripe_clientes from anon, authenticated, service_role;
grant select on public.billing_stripe_clientes to service_role;

-- ── 5. billing_stripe_eventos: o recibo de cada evento APLICADO ──
create table if not exists public.billing_stripe_eventos (
  event_id text primary key,
  tipo text not null,
  modo text not null,
  organization_id uuid references public.organizations(id) on delete set null,
  resultado text not null,
  motivo text,
  recebido_em timestamptz not null default now(),
  constraint billing_stripe_eventos_event_id_formato check (event_id ~ '^evt_[A-Za-z0-9]{1,128}$'),
  constraint billing_stripe_eventos_modo_check check (modo in ('teste', 'producao'))
);

-- Banco que já tinha a tabela (prévia, desenvolvimento) ganha a coluna.
alter table public.billing_stripe_eventos add column if not exists motivo text;
alter table public.billing_stripe_eventos add column if not exists valor_cents bigint;
alter table public.billing_stripe_eventos add column if not exists stripe_invoice_id text;
alter table public.billing_stripe_eventos add column if not exists alarme text;

create index if not exists billing_stripe_eventos_fatura_idx
  on public.billing_stripe_eventos (stripe_invoice_id, tipo)
  where stripe_invoice_id is not null;

comment on column public.billing_stripe_eventos.stripe_invoice_id is
  '1130: a fatura da Stripe (in_...) do evento (invoice.paid, charge.refunded, charge.dispute.*), quando conhecida. É por ela que o reembolso de uma fatura cujo invoice.paid saiu divergente ou ignorado vira fim (ignorado, motivo fatura_nao_aplicada) em vez de pedir reentrega para sempre.';

comment on column public.billing_stripe_eventos.valor_cents is
  '1130: valor em centavos de dólar do evento de dinheiro devolvido ou contestado: o total reembolsado até aqui (charge.refunded, amount_refunded acumulado) ou o valor da disputa (charge.dispute.created e charge.dispute.closed). Nulo nos outros eventos.';

comment on column public.billing_stripe_eventos.alarme is
  '1130: o alarme do desfecho do evento (o mesmo que fn_billing_stripe_aplicar_evento devolve), gravado no recibo. O repetido o devolve de novo: a aplicação avisa depois do commit, e se caiu antes de avisar a reentrega da Stripe (que só vem sem 2xx) refaz o aviso. Nulo sem alarme.';

comment on column public.billing_stripe_eventos.motivo is
  '1130: por que o evento foi ignorado sem aplicar (assinatura_encerrada_na_stripe: invoice.paid ou checkout.session.completed de assinatura canceled/incomplete_expired), ou o alarme do desfecho. Nulo no aplicado comum. Evento com livemode divergente do modo da chave não tem recibo: é recusado e a Stripe reentrega.';

comment on table public.billing_stripe_eventos is
  '1130: um evento da Stripe dos planos por linha, gravado na MESMA transação que o aplica (fn_billing_stripe_aplicar_evento): se a aplicação falha, a linha não existe e a reentrega da Stripe tenta de novo. organization_id nulo quando o evento não casou com nenhuma organização. Deny-all.';

alter table public.billing_stripe_eventos enable row level security;
revoke all on public.billing_stripe_eventos from anon, authenticated, service_role;
grant select on public.billing_stripe_eventos to service_role;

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

-- ── 6b. Período pago vigente e impedimento de troca de gateway ──
--
-- A régua de "período pago vigente" é a do Asaas (fn_billing_asaas_aplicar_pagamento,
-- 0942, troca_de_plano_com_periodo_vigente): contrato ativa com current_period_end
-- no futuro e um pagamento recebido, sem estorno, cobrindo além de agora.
create or replace function public.fn_billing_periodo_pago_vigente(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
           select 1 from public.billing_contracts c
            where c.organization_id = p_org
              and c.status = 'ativa'
              and c.current_period_end is not null
              and c.current_period_end > now()
         )
     and exists (
           select 1 from public.billing_payments p
            where p.organization_id = p_org
              and p.status in ('RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH')
              and p.billing_period_end > now()
              and not exists (
                select 1 from public.billing_payments r
                 where r.estorna_pagamento_id = p.id and r.status = 'REFUNDED'
              )
         );
$$;

comment on function public.fn_billing_periodo_pago_vigente(uuid) is
  '1130: a organização tem período pago vigente (contrato ativa com current_period_end futuro e pagamento recebido, sem estorno, com billing_period_end futuro). Mesma régua de troca_de_plano_com_periodo_vigente do Asaas (0942).';

revoke execute on function public.fn_billing_periodo_pago_vigente(uuid) from public, anon, authenticated;
grant execute on function public.fn_billing_periodo_pago_vigente(uuid) to service_role;

-- O que impede a organização de mudar de gateway (trocar o país, ou abrir o
-- checkout da Stripe): assinatura viva em qualquer gateway, período pago
-- vigente, ou pedido de assinatura do Asaas com cobrança em aberto (a mesma
-- leitura da régua de cobrança, fn_billing_pedidos_de_assinatura_em_aberto).
-- Nulo = nada impede.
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
  return null;
end;
$$;

comment on function public.fn_billing_impedimento_de_troca_de_gateway(uuid) is
  '1130: assinatura_viva (Stripe ou Asaas sem marcador de encerramento), periodo_pago_vigente (fn_billing_periodo_pago_vigente) ou pedido_de_assinatura_aberto (fn_billing_pedidos_de_assinatura_em_aberto); nulo quando nada impede. Lida pela troca de país e pelo checkout da Stripe.';

revoke execute on function public.fn_billing_impedimento_de_troca_de_gateway(uuid) from public, anon, authenticated;
grant execute on function public.fn_billing_impedimento_de_troca_de_gateway(uuid) to service_role;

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
  v_motivo text;
  v_status_sub text := nullif(p_dados->>'status_assinatura', '');
  v_renovacao boolean := false;
  v_plano_efetivo uuid;
  v_ultimo_pago_cents bigint;
  v_pago record;
  v_valor_evento bigint;
  v_estorno uuid;
  v_org_do_cliente uuid;
  v_cortar boolean := false;
  v_corte jsonb;
  v_status_disputa text := nullif(p_dados->>'status_da_disputa', '');
  v_alarme_gravado text;
begin
  if p_modo not in ('teste', 'producao') then
    raise exception 'billing_modo_invalido' using errcode = '22023';
  end if;
  if p_event_id is null or p_event_id !~ '^evt_[A-Za-z0-9]{1,128}$' then
    raise exception 'billing_event_id_invalido' using errcode = '22023';
  end if;

  -- O livemode do evento tem de bater com o modo da chave que o servidor usa
  -- (producao = live; ausente conta como divergente). Divergente (chave de
  -- produção recebendo evento de teste, ou o contrário) é RECUSADO antes do
  -- recibo: nada é gravado e a Stripe reentrega depois que a chave for
  -- corrigida. O servidor já recusa antes de chamar; esta é a guarda do banco.
  if (p_dados->'livemode') is distinct from to_jsonb(p_modo = 'producao') then
    raise exception 'billing_livemode_divergente' using errcode = '22023';
  end if;

  -- Recibo primeiro, na MESMA transação: repetido sai sem efeito; falha
  -- depois daqui desfaz o recibo junto.
  insert into public.billing_stripe_eventos (event_id, tipo, modo, resultado)
  values (p_event_id, coalesce(nullif(p_tipo, ''), 'desconhecido'), p_modo, 'processando')
  on conflict (event_id) do nothing;
  if not found then
    -- A organização é a do recibo gravado (nunca do corpo). O alarme gravado
    -- volta no repetido: a aplicação avisa depois do commit, e a reentrega
    -- (só sem 2xx) refaz o aviso que pode ter se perdido.
    select e.organization_id, e.alarme into v_org, v_alarme_gravado
      from public.billing_stripe_eventos e
     where e.event_id = p_event_id;
    -- Reentrega do estorno ou da disputa perdida que pediu o cancelamento da
    -- assinatura na Stripe: se o pedido segue pendente (a aplicação não
    -- conseguiu cancelar e respondeu erro) e foi ESTE evento que o gravou
    -- (stripe_cancelamento_evento_id), devolve a assinatura de novo para a
    -- aplicação tentar. Reentrega de outro evento nunca cancela: a assinatura
    -- pode ter sido paga de novo. A assinatura vem do CONTRATO, nunca do corpo.
    if p_tipo in ('charge.refunded', 'charge.dispute.closed') and v_org is not null then
      select c.stripe_subscription_id into v_sub
        from public.billing_contracts c
       where c.organization_id = v_org
         and c.stripe_cancelamento_pedido_em is not null
         and c.stripe_cancelamento_evento_id = p_event_id
         and c.stripe_assinatura_encerrada_em is null
         and c.stripe_subscription_id is not null;
      if found then
        return jsonb_build_object('resultado', 'repetido', 'organization_id', v_org, 'alarme', v_alarme_gravado, 'cancelar_assinatura', v_sub);
      end if;
    end if;
    return jsonb_build_object('resultado', 'repetido', 'organization_id', v_org, 'alarme', v_alarme_gravado);
  end if;

  begin
    v_org := nullif(p_dados->>'organization_id', '')::uuid;
  exception when others then
    v_org := null;
  end;

  -- Reembolso e disputa: a organização vem do PAGAMENTO desta fatura gravado
  -- aqui (stripe_invoice_id), nunca do corpo; o customer do evento ainda tem
  -- de ser o gravado para ela (abaixo), como nos outros eventos.
  v_invoice := nullif(p_dados->>'invoice_id', '');
  if p_tipo in ('charge.refunded', 'charge.dispute.created', 'charge.dispute.closed') then
    v_org := null;
    if v_invoice is not null then
      select bp.organization_id into v_org
        from public.billing_payments bp
       where bp.stripe_invoice_id = v_invoice and bp.origem = 'stripe';
    end if;
    -- Reembolso ou disputa que chega ANTES do invoice.paid da mesma fatura: o
    -- customer é nosso, mas o pagamento ainda não foi gravado. Gravar recibo
    -- aqui perderia o evento (a Stripe não reentrega 2xx) e o invoice.paid
    -- atrasado entraria como pagamento válido. Sai SEM recibo e com o
    -- resultado pagamento_ainda_nao_gravado: a rota responde erro e a Stripe
    -- reentrega depois. Customer que não é nosso segue sem_vinculo terminal.
    if v_org is null and v_invoice is not null and v_customer is not null then
      select bsc.organization_id into v_org_do_cliente
        from public.billing_stripe_clientes bsc
       where bsc.stripe_customer_id = v_customer and bsc.modo = p_modo;
      if found then
        v_valor_evento := coalesce(
          nullif(p_dados->>'valor_reembolsado_cents', '')::bigint,
          nullif(p_dados->>'valor_em_disputa_cents', '')::bigint
        );
        -- O invoice.paid desta fatura JÁ chegou e saiu divergente, ignorado ou
        -- sem_vinculo mantendo a organização (contrato inexistente) — nada
        -- gravado em billing_payments: o pagamento nunca vai existir, e
        -- pedir reentrega deixaria o evento em erro para sempre. Fim: recibo
        -- ignorado com o motivo fatura_nao_aplicada (a aplicação avisa).
        -- O recibo com organização NULA também vale (fatura avulsa do painel,
        -- sem assinatura nem metadata, ou customer divergente: sem_vinculo sem
        -- organização): o invoice_id é único na Stripe e o customer deste
        -- evento já foi conferido como nosso acima.
        if exists (
          select 1 from public.billing_stripe_eventos e
           where e.tipo = 'invoice.paid'
             and e.stripe_invoice_id = v_invoice
             and e.modo = p_modo
             and (e.organization_id = v_org_do_cliente or e.organization_id is null)
             and e.resultado in ('divergente', 'ignorado', 'sem_vinculo')
        ) then
          update public.billing_stripe_eventos
             set resultado = 'ignorado',
                 organization_id = v_org_do_cliente,
                 motivo = 'fatura_nao_aplicada',
                 valor_cents = v_valor_evento,
                 stripe_invoice_id = case when v_invoice ~ '^in_[A-Za-z0-9]{1,128}$' then v_invoice end
           where event_id = p_event_id;
          return jsonb_build_object(
            'resultado', 'ignorado',
            'organization_id', v_org_do_cliente,
            'alarme', null,
            'motivo', 'fatura_nao_aplicada',
            'payment_id', null,
            'valor_cents', v_valor_evento
          );
        end if;
        delete from public.billing_stripe_eventos where event_id = p_event_id;
        return jsonb_build_object(
          'resultado', 'pagamento_ainda_nao_gravado',
          'organization_id', v_org_do_cliente,
          'alarme', null,
          'motivo', null,
          'payment_id', null,
          'valor_cents', coalesce(
            nullif(p_dados->>'valor_reembolsado_cents', '')::bigint,
            nullif(p_dados->>'valor_em_disputa_cents', '')::bigint
          )
        );
      end if;
    end if;
  end if;

  if p_tipo not in (
    'checkout.session.completed', 'invoice.paid', 'invoice.payment_failed',
    'customer.subscription.updated', 'customer.subscription.deleted',
    'charge.refunded', 'charge.dispute.created', 'charge.dispute.closed'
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

  -- Fatura paga de assinatura que a Stripe já encerrou (canceled) ou que
  -- expirou sem o primeiro pagamento (incomplete_expired): não concede período
  -- nem limpa stripe_assinatura_encerrada_em. Antes da checagem de duplicada,
  -- para fatura atrasada de assinatura morta não soar alarme de cobrança dupla.
  if v_resultado is null and p_tipo in ('invoice.paid', 'checkout.session.completed')
    and v_status_sub in ('canceled', 'incomplete_expired') then
    v_resultado := 'ignorado';
    v_motivo := 'assinatura_encerrada_na_stripe';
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

  -- Mesma régua do Asaas (troca_de_plano_com_periodo_vigente, 0942): com
  -- período pago vigente (Pix anual, cartão parcelado, outra assinatura já
  -- encerrada com o período em curso), a Stripe de OUTRO plano não troca o
  -- plano nem estende o período: divergente com alarme, nada muda.
  --
  -- Não vale para a RENOVAÇÃO da assinatura viva do próprio contrato. Renovação
  -- exige as DUAS provas: motivo_da_fatura = subscription_cycle E um pagamento
  -- Stripe JÁ APLICADO dessa mesma assinatura nesta organização (a compra:
  -- status recebido e SEM linha de estorno apontando para ele, a mesma régua de
  -- fn_billing_periodo_pago_vigente; compra estornada não habilita renovação). Sem
  -- isso a fatura é COMPRA e passa pela régua de compra: motivo ausente, a
  -- primeira fatura perdida, zerada ou nunca aplicada nunca concedem o plano do
  -- contrato por isenção de renovação. O plan_id do metadata da assinatura nunca
  -- muda, e o admin da plataforma pode ter trocado o plano do contrato
  -- (fn_billing_trocar_plano): a renovação estende o período e grava o
  -- pagamento mantendo o plano do CONTRATO, com o alarme
  -- plano_do_metadata_diverge_do_contrato. A PRIMEIRA fatura da assinatura
  -- (checkout.session.completed chegou antes e já a ligou) é a compra: o
  -- plano do metadata vale, como antes.
  if v_resultado is null and p_tipo in ('checkout.session.completed', 'invoice.paid') then
    begin
      v_plan_id := nullif(p_dados->>'plan_id', '')::uuid;
    exception when others then
      v_plan_id := null;
    end;
    -- Último pagamento aplicado e não estornado da MESMA assinatura, de fatura
    -- de compra ou de ciclo (fatura avulsa ou de ajuste não prova compra nem
    -- vira piso): prova a compra e é o piso de valor da renovação (abaixo).
    select bp.gross_cents into v_ultimo_pago_cents
      from public.billing_payments bp
     where bp.organization_id = v_org
       and bp.origem = 'stripe'
       and bp.stripe_subscription_id = v_sub
       and bp.stripe_motivo_da_fatura in ('subscription_create', 'subscription_cycle')
       and bp.status in ('RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH')
       and not exists (
         select 1 from public.billing_payments r
          where r.estorna_pagamento_id = bp.id and r.status = 'REFUNDED'
       )
     order by bp.paid_at desc, bp.created_at desc
     limit 1;
    v_renovacao := p_tipo = 'invoice.paid'
      and v_sub is not null
      and v_contract.stripe_subscription_id is not distinct from v_sub
      and v_contract.stripe_assinatura_encerrada_em is null
      and coalesce(p_dados->>'motivo_da_fatura', '') = 'subscription_cycle'
      and v_ultimo_pago_cents is not null;
    if not v_renovacao
      and v_contract.status = 'ativa'
      and v_contract.plan_id is distinct from v_plan_id
      and public.fn_billing_periodo_pago_vigente(v_org) then
      v_resultado := 'divergente';
      v_alarme := 'troca_de_plano_com_periodo_vigente';
    end if;
  end if;

  if v_resultado is null and p_tipo = 'checkout.session.completed' then
    if v_sub is null then
      v_resultado := 'ignorado';
    elsif v_contract.stripe_subscription_id = v_sub and v_contract.stripe_assinatura_encerrada_em is null then
      v_resultado := 'ja_aplicado';
    else
      -- Outra assinatura: o pedido de cancelamento era da anterior e não vale para esta.
      update public.billing_contracts
         set stripe_subscription_id = v_sub,
             stripe_assinatura_encerrada_em = null,
             stripe_cancelamento_pedido_em = case
               when v_contract.stripe_subscription_id is distinct from v_sub then null
               else v_contract.stripe_cancelamento_pedido_em
             end,
             stripe_cancelamento_evento_id = case
               when v_contract.stripe_subscription_id is distinct from v_sub then null
               else v_contract.stripe_cancelamento_evento_id
             end,
             stripe_cancelamento_tentativas = case
               when v_contract.stripe_subscription_id is distinct from v_sub then 0
               else v_contract.stripe_cancelamento_tentativas
             end,
             stripe_cancelamento_ultima_tentativa_em = case
               when v_contract.stripe_subscription_id is distinct from v_sub then null
               else v_contract.stripe_cancelamento_ultima_tentativa_em
             end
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
    -- Renovação da assinatura viva: o plano é o do CONTRATO (a troca do admin vale).
    v_plano_efetivo := case when v_renovacao then v_contract.plan_id else v_plan_id end;
    select * into v_plano from public.billing_plans where id = v_plano_efetivo;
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
    elsif v_renovacao and v_valor < coalesce(least(case v_ciclo
        when 'yearly' then v_plano.price_yearly_usd_cents
        when 'semiannual' then v_plano.price_semiannual_usd_cents
        else v_plano.price_monthly_usd_cents
      end, v_ultimo_pago_cents), 0) then
      -- Mesma régua da renovação do Asaas (0942): valor ABAIXO do piso não grava
      -- pagamento nem estende o período (divergente com alarme; o admin decide).
      -- O piso é o MENOR entre o preço em USD atual do plano do contrato para o
      -- ciclo da fatura e o último pagamento aplicado dessa mesma assinatura: a
      -- Stripe cobra o preço com que a assinatura nasceu, então subir o preço do
      -- catálogo, ou o admin trocar o contrato para um plano mais caro, não
      -- reprova o assinante antigo (o pagamento anterior é o piso). Preço em USD
      -- vazio deixa só o último pagamento (least ignora nulo). Cupom ou crédito
      -- que leve a renovação abaixo dos dois continua divergente: aceito, o
      -- alarme avisa e uma pessoa resolve.
      v_resultado := 'divergente';
      v_alarme := 'renovacao_valor_abaixo_do_ciclo';
    elsif not v_renovacao
      and coalesce(p_dados->>'motivo_da_fatura', '') = 'subscription_create'
      and v_valor < coalesce(case v_ciclo
        when 'yearly' then v_plano.price_yearly_usd_cents
        when 'semiannual' then v_plano.price_semiannual_usd_cents
        else v_plano.price_monthly_usd_cents
      end, 0) then
      -- Piso da COMPRA, só na primeira fatura (subscription_create): o valor
      -- tem de cobrir o preço em USD do plano do metadata para o ciclo, que é
      -- o mesmo preço com que o checkout criou a assinatura (o checkout não
      -- aceita cupom). Abaixo: divergente com alarme, nada gravado. Não vale
      -- para a fatura de ciclo que cai na régua de compra (compra perdida ou
      -- estornada): ela é cobrada pelo preço com que a assinatura nasceu, e o
      -- catálogo pode ter subido. Preço em USD vazio não confere.
      v_resultado := 'divergente';
      v_alarme := 'compra_valor_abaixo_do_preco';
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
        organization_id, contract_id, stripe_invoice_id, stripe_subscription_id, stripe_motivo_da_fatura, gross_cents, currency, status, paid_at,
        billing_period_start, billing_period_end, chave, nota, criado_por, origem, order_id
      ) values (
        v_org, v_contract.id, v_invoice, v_sub, nullif(p_dados->>'motivo_da_fatura', ''), v_valor, 'USD', 'RECEIVED', now(),
        v_inicio, v_fim, md5('HC:stripe:inv:' || v_invoice)::uuid, 'Stripe: assinatura', null, 'stripe', null
      )
      returning id into v_payment;

      v_novo_fim := greatest(v_contract.current_period_end, v_fim);
      v_novo_status := case when v_novo_fim > now() then 'ativa' else v_contract.status end;

      update public.billing_contracts
         set plan_id = v_plano_efetivo,
             cycle = v_ciclo,
             gateway = 'stripe',
             stripe_subscription_id = v_sub,
             stripe_assinatura_encerrada_em = null,
             -- Fatura paga e aplicada depois do pedido de cancelamento (da mesma
             -- assinatura ou de outra): o cliente pagou de novo, não se cancela.
             stripe_cancelamento_pedido_em = null,
             stripe_cancelamento_evento_id = null,
             stripe_cancelamento_tentativas = 0,
             stripe_cancelamento_ultima_tentativa_em = null,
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
      if v_contract.plan_id is distinct from v_plano_efetivo then
        insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
        values (v_org, v_contract.id, 'plano', v_contract.plan_id::text, v_plano_efetivo::text, 'stripe_invoice_paid', null);
      end if;
      if v_contract.cancel_at_period_end is distinct from v_cancel then
        insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
        values (v_org, v_contract.id, 'cancelar_no_fim', v_contract.cancel_at_period_end::text, v_cancel::text, 'stripe_invoice_paid', null);
      end if;

      if v_contract.status = 'cancelada' and v_novo_status = 'ativa' then
        perform public.fn_billing_asaas_devolver_carencia(v_org, v_contract.id);
      end if;

      -- Renovou com o plano do contrato e o metadata diz outro: aviso, sem bloquear.
      if v_renovacao and v_plan_id is distinct from v_contract.plan_id then
        v_alarme := 'plano_do_metadata_diverge_do_contrato';
      end if;

      v_resultado := 'aplicado';
    end if;
  end if;

  -- Reembolso pela Stripe (painel ou API). amount_refunded é ACUMULADO: cada
  -- charge.refunded traz o total devolvido até ali.
  --   * total (acumulado >= gross_cents do pagamento): linha REFUNDED nova
  --     apontando para o pagamento (estorna_pagamento_id, um por pagamento,
  --     chave determinística), com o período do original (como o estorno
  --     manual; billing_payments_periodo_check só aceita período nulo do Asaas). A partir dela o pagamento deixa de contar como
  --     período pago vigente e como último pago da renovação.
  --   * parcial: nenhuma linha (qualquer REFUNDED ligada anula o pagamento em
  --     todo leitor); o pagamento continua valendo, o valor fica no recibo
  --     (valor_cents) e soa o alarme parcialmente_estornado.
  -- Efeito no contrato do estorno TOTAL (D-086, a mesma regra do Asaas): corta
  -- o plano na hora quando o pagamento estornado é o que sustenta o período
  -- vigente do contrato (fn_billing_stripe_cortar_por_estorno, abaixo), e pede
  -- o cancelamento da assinatura na Stripe (cancelar_assinatura no retorno; a
  -- aplicação faz a chamada). Estorno de pagamento antigo só alarma.
  if v_resultado is null and p_tipo = 'charge.refunded' then
    v_valor_evento := nullif(p_dados->>'valor_reembolsado_cents', '')::bigint;
    select * into v_pago from public.billing_payments
     where stripe_invoice_id = v_invoice and organization_id = v_org and origem = 'stripe';
    if not found then
      v_resultado := 'sem_vinculo';
    elsif coalesce(v_valor_evento, 0) <= 0 or upper(coalesce(p_dados->>'moeda', '')) <> 'USD' then
      v_resultado := 'ignorado';
      v_alarme := 'reembolso_sem_valor_em_usd';
    elsif exists (select 1 from public.billing_payments where estorna_pagamento_id = v_pago.id) then
      -- Já estornado por inteiro (eventos podem chegar fora de ordem).
      v_resultado := 'ja_aplicado';
    elsif v_valor_evento < v_pago.gross_cents then
      v_resultado := 'aplicado';
      v_alarme := 'parcialmente_estornado';
    else
      insert into public.billing_payments (
        organization_id, contract_id, gross_cents, currency, status, paid_at,
        billing_period_start, billing_period_end, chave, nota, criado_por, origem, order_id,
        estorna_pagamento_id
      ) values (
        v_org, v_pago.contract_id, v_pago.gross_cents, 'USD', 'REFUNDED', now(),
        v_pago.billing_period_start, v_pago.billing_period_end, md5('HC:stripe:refund:' || v_invoice)::uuid, 'Stripe: reembolso', null, 'stripe', null,
        v_pago.id
      )
      on conflict do nothing
      returning id into v_estorno;
      if v_estorno is null then
        v_resultado := 'ja_aplicado';
      else
        v_payment := v_estorno;
        v_resultado := 'aplicado';
        v_alarme := 'estorno_confirmado';
        v_cortar := true;
      end if;
    end if;
  end if;

  -- Disputa aberta: o dinheiro está retido e a disputa pode ser ganha. Só
  -- registra o valor no recibo e soa o alarme, sem linha nenhuma (uma linha
  -- ligada ao pagamento ocuparia o lugar do estorno) e sem mexer no contrato.
  if v_resultado is null and p_tipo = 'charge.dispute.created' then
    v_valor_evento := nullif(p_dados->>'valor_em_disputa_cents', '')::bigint;
    if not exists (
      select 1 from public.billing_payments
       where stripe_invoice_id = v_invoice and organization_id = v_org and origem = 'stripe'
    ) then
      v_resultado := 'sem_vinculo';
    else
      v_resultado := 'aplicado';
      v_alarme := 'disputa_aberta';
    end if;
  end if;

  -- Disputa encerrada. PERDIDA (status lost) é estorno total (decisão do dono
  -- do produto, 04/12): a mesma linha REFUNDED do charge.refunded (mesma chave
  -- determinística e o mesmo um-por-pagamento de estorna_pagamento_id, então
  -- reembolso e disputa perdida do mesmo pagamento dão UMA linha e UM corte) e
  -- o mesmo corte. Ganha (won) só registra o recibo e o alarme informativo
  -- disputa_ganha; qualquer outro desfecho, disputa_encerrada.
  if v_resultado is null and p_tipo = 'charge.dispute.closed' then
    v_valor_evento := nullif(p_dados->>'valor_em_disputa_cents', '')::bigint;
    select * into v_pago from public.billing_payments
     where stripe_invoice_id = v_invoice and organization_id = v_org and origem = 'stripe';
    if not found then
      v_resultado := 'sem_vinculo';
    elsif v_status_disputa is distinct from 'lost' then
      v_resultado := 'aplicado';
      v_alarme := case when v_status_disputa = 'won' then 'disputa_ganha' else 'disputa_encerrada' end;
    elsif exists (select 1 from public.billing_payments where estorna_pagamento_id = v_pago.id) then
      v_resultado := 'ja_aplicado';
    else
      insert into public.billing_payments (
        organization_id, contract_id, gross_cents, currency, status, paid_at,
        billing_period_start, billing_period_end, chave, nota, criado_por, origem, order_id,
        estorna_pagamento_id
      ) values (
        v_org, v_pago.contract_id, v_pago.gross_cents, 'USD', 'REFUNDED', now(),
        v_pago.billing_period_start, v_pago.billing_period_end, md5('HC:stripe:refund:' || v_invoice)::uuid, 'Stripe: disputa perdida', null, 'stripe', null,
        v_pago.id
      )
      on conflict do nothing
      returning id into v_estorno;
      if v_estorno is null then
        v_resultado := 'ja_aplicado';
      else
        v_payment := v_estorno;
        v_resultado := 'aplicado';
        v_alarme := 'disputa_perdida';
        v_cortar := true;
      end if;
    end if;
  end if;

  -- O corte do estorno total (reembolso total ou disputa perdida), na mesma
  -- transação que grava a linha REFUNDED. Como no Asaas, uma falha inesperada
  -- do corte não desfaz o registro do estorno (vira o corte estorno_corte_falhou,
  -- que avisa); o que pede nova tentativa (deadlock, trava, serialização) sobe.
  if v_cortar then
    begin
      v_corte := public.fn_billing_stripe_cortar_por_estorno(v_org, v_pago.id);
    exception
      when lock_not_available or deadlock_detected or serialization_failure then
        raise;
      when others then
        raise warning 'billing_stripe_estorno_corte_falhou: organizacao=%, pagamento=%, sqlerrm=%', v_org, v_pago.id, sqlerrm;
        v_corte := jsonb_build_object('corte', 'estorno_corte_falhou', 'cancelar_assinatura', null);
        -- Como o Asaas (remover_assinatura_pendente): o corte falhou, mas a
        -- assinatura do pagamento estornado, se for a do contrato e o pagamento
        -- for do período vigente, ainda tem de parar de cobrar. O bloco acima
        -- desfez o que o corte gravou; o pedido é gravado de novo aqui, num bloco
        -- protegido (a falha dele não desfaz o estorno).
        begin
          if v_pago.stripe_subscription_id is not null
            and exists (
              select 1 from public.billing_contracts
               where organization_id = v_org
                 and stripe_subscription_id = v_pago.stripe_subscription_id
                 and stripe_assinatura_encerrada_em is null
            )
            and public.fn_billing_stripe_estorno_do_periodo_vigente(v_org, v_pago.id)
          then
            update public.billing_contracts
               set stripe_cancelamento_pedido_em = coalesce(stripe_cancelamento_pedido_em, now())
             where organization_id = v_org;
            v_corte := jsonb_build_object('corte', 'estorno_corte_falhou', 'cancelar_assinatura', v_pago.stripe_subscription_id);
          end if;
        exception when others then
          null;
        end;
    end;
    -- A origem do pedido: só a reentrega DESTE evento devolve o pedido no repetido.
    if v_corte->>'cancelar_assinatura' is not null then
      update public.billing_contracts
         set stripe_cancelamento_evento_id = p_event_id,
             stripe_cancelamento_tentativas = 0,
             stripe_cancelamento_ultima_tentativa_em = null
       where organization_id = v_org;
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
    elsif p_tipo = 'customer.subscription.deleted' or v_status_sub in ('canceled', 'incomplete_expired') then
      -- subscription.updated com a assinatura já encerrada na Stripe (canceled,
      -- incomplete_expired) encerra como o deleted: a Stripe não fica viva para sempre.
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
         organization_id = v_org,
         motivo = coalesce(v_motivo, v_alarme),
         alarme = v_alarme,
         valor_cents = v_valor_evento,
         stripe_invoice_id = case
           when p_tipo in ('invoice.paid', 'charge.refunded', 'charge.dispute.created', 'charge.dispute.closed')
             and v_invoice ~ '^in_[A-Za-z0-9]{1,128}$' then v_invoice
         end
   where event_id = p_event_id;

  return jsonb_build_object(
    'resultado', v_resultado, 'organization_id', v_org, 'alarme', v_alarme, 'motivo', v_motivo,
    'payment_id', v_payment, 'valor_cents', v_valor_evento,
    'corte', v_corte->>'corte', 'cancelar_assinatura', v_corte->>'cancelar_assinatura'
  );
end;
$$;

comment on function public.fn_billing_stripe_aplicar_evento(text, text, text, jsonb) is
  '1130: aplica um evento da Stripe dos planos (empresas dos EUA) no mesmo billing_contracts do Asaas. Recibo em billing_stripe_eventos na mesma transação (repetido = sem efeito; falha = sem recibo, a Stripe reentrega). A organização do metadata só vale com o customer gravado em billing_stripe_clientes. invoice.paid grava billing_payments (USD, único por stripe_invoice_id) e estende o período com greatest(), fim exclusivo 00:00 de São Paulo do dia seguinte; invoice.payment_failed chama fn_billing_conferir_vencimento; subscription.updated sincroniza cancel_at_period_end; subscription.deleted liga cancel_at_period_end e grava stripe_assinatura_encerrada_em. Outra assinatura viva (Asaas ou Stripe) no contrato: divergente, nada muda. livemode do evento diferente do modo da chave: recusado (billing_livemode_divergente) antes do recibo, a Stripe reentrega. invoice.paid e checkout.session.completed de assinatura canceled/incomplete_expired: ignorado (motivo assinatura_encerrada_na_stripe); subscription.updated com esse status grava stripe_assinatura_encerrada_em. Outro plano com período pago vigente (fn_billing_periodo_pago_vigente): divergente, alarme troca_de_plano_com_periodo_vigente, salvo na renovação da assinatura viva do próprio contrato (motivo_da_fatura = subscription_cycle E pagamento Stripe já aplicado da mesma assinatura em billing_payments.stripe_subscription_id; sem as duas provas, inclusive motivo ausente, é compra): ela estende o período e grava o pagamento mantendo o plan_id do contrato (a troca do admin vale), com o alarme plano_do_metadata_diverge_do_contrato quando o metadata diz outro plano. Compra aplicada = pagamento Stripe recebido da mesma assinatura sem linha de estorno (REFUNDED com estorna_pagamento_id). Renovação com valor abaixo do menor entre o preço em USD atual do plano do contrato para o ciclo e o último pagamento aplicado da mesma assinatura: divergente, alarme renovacao_valor_abaixo_do_ciclo, nada gravado (cupom ou crédito abaixo dos dois também; o alarme avisa e uma pessoa resolve). Só conta como último pago a fatura de subscription_create ou subscription_cycle (billing_payments.stripe_motivo_da_fatura). Primeira fatura (subscription_create) abaixo do preço em USD do plano do metadata para o ciclo: divergente, alarme compra_valor_abaixo_do_preco. charge.refunded (organização pelo pagamento da fatura, customer conferido): reembolso total grava linha REFUNDED com estorna_pagamento_id (alarme estorno_confirmado) e corta o plano (D-086, fn_billing_stripe_cortar_por_estorno: só quando o pagamento sustenta o período vigente; devolve corte e cancelar_assinatura, a assinatura do contrato que a aplicação cancela na Stripe), parcial só registra o valor no recibo (alarme parcialmente_estornado) e não mexe no contrato. charge.dispute.created: só registra o valor e soa o alarme disputa_aberta. charge.dispute.closed com status lost: estorno total (mesma linha REFUNDED, um por pagamento, e o mesmo corte; alarme disputa_perdida); won: só o recibo e o alarme disputa_ganha; outro status: disputa_encerrada. Falha inesperada do corte não desfaz o estorno (corte estorno_corte_falhou) e, como no Asaas, ainda pede o cancelamento quando a assinatura do pagamento é a do contrato e o pagamento é do período vigente. O pedido guarda o evento que o gravou (stripe_cancelamento_evento_id); a reentrega (repetido) DESSE evento com o pedido ainda pendente devolve cancelar_assinatura de novo, e a de qualquer outro evento não. invoice.paid aplicado limpa o pedido (o cliente pagou de novo). O repetido devolve a organização e o alarme do recibo (billing_stripe_eventos.alarme), para a aplicação refazer o aviso na reentrega. Reembolso ou disputa de customer gravado em billing_stripe_clientes (mesmo modo) cuja fatura ainda não tem pagamento: pagamento_ainda_nao_gravado, SEM recibo (a rota responde erro e a Stripe reentrega), salvo quando o invoice.paid dessa fatura já tem recibo divergente, ignorado ou sem_vinculo da mesma organização ou sem organização (fatura avulsa, customer divergente) (billing_stripe_eventos.stripe_invoice_id): aí é fim, recibo ignorado com motivo fatura_nao_aplicada; customer desconhecido ou sem fatura: sem_vinculo terminal.';

revoke execute on function public.fn_billing_stripe_aplicar_evento(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.fn_billing_stripe_aplicar_evento(text, text, text, jsonb) to service_role;

-- ── 8. Pedido de assinatura pelo Asaas de quem é da Stripe ──
--
-- O provedor sai do CONTRATO primeiro: com assinatura da Stripe viva, a
-- empresa segue na Stripe mesmo que o país mude; sem assinatura viva em
-- gateway nenhum, país US assina pela Stripe. O pedido de ASSINATURA pelo
-- Asaas (billing_orders, criado por fn_billing_criar_pedido) é recusado
-- nesses dois casos: seriam duas assinaturas cobrando. Assinatura do Asaas
-- viva já é recusada por fn_billing_criar_pedido (billing_ja_tem_assinatura_asaas).
-- O app recusa antes (iniciarAssinatura, iniciarCompra); este gatilho é a
-- guarda do banco, sob a mesma trava billing_assinatura: do webhook da Stripe.
create or replace function public.fn_billing_pedido_respeita_provedor()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_contract record;
  v_pais text;
begin
  if new.tipo is distinct from 'assinatura' then
    return new;
  end if;
  select stripe_subscription_id, stripe_assinatura_encerrada_em, asaas_subscription_id, asaas_assinatura_encerrada_em
    into v_contract
    from public.billing_contracts
   where organization_id = new.organization_id;
  if found and v_contract.stripe_subscription_id is not null and v_contract.stripe_assinatura_encerrada_em is null then
    raise exception 'billing_assinatura_pela_stripe' using errcode = '22023';
  end if;
  if found and v_contract.asaas_subscription_id is not null and v_contract.asaas_assinatura_encerrada_em is null then
    return new;
  end if;
  select upper(btrim(coalesce(country, ''))) into v_pais from public.organizations where id = new.organization_id;
  if v_pais = 'US' then
    raise exception 'billing_assinatura_pela_stripe' using errcode = '22023';
  end if;
  return new;
end;
$$;

comment on function public.fn_billing_pedido_respeita_provedor() is
  '1130: recusa (billing_assinatura_pela_stripe) o pedido de assinatura pelo Asaas de organização com assinatura da Stripe viva no contrato ou, sem assinatura viva em gateway nenhum, com país US. Mesma regra de lib/billing/stripe/provedor.ts.';

revoke execute on function public.fn_billing_pedido_respeita_provedor() from public, anon, authenticated;
grant execute on function public.fn_billing_pedido_respeita_provedor() to service_role;

drop trigger if exists trg_billing_pedido_respeita_provedor on public.billing_orders;
create trigger trg_billing_pedido_respeita_provedor
  before insert on public.billing_orders
  for each row execute function public.fn_billing_pedido_respeita_provedor();

-- ── 9. Pagamento do Asaas com a Stripe viva ──
--
-- Redefinição da versão FINAL de fn_billing_asaas_aplicar_pagamento (a da
-- migration 1026), idêntica salvo a guarda nova: pedido de assinatura do
-- Asaas aberto antes e pago depois que a Stripe ficou viva vira divergente
-- (assinatura_duplicada), como a outra assinatura do Asaas viva.
create or replace function public.fn_billing_asaas_aplicar_pagamento(p_confirmacao jsonb, p_ambiente text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment_id text := nullif(p_confirmacao->>'id', '');
  v_status text := p_confirmacao->>'status';
  v_subscription text := nullif(p_confirmacao->>'subscription', '');
  v_external_reference text := nullif(p_confirmacao->>'externalReference', '');
  v_customer text := nullif(p_confirmacao->>'customer', '');
  v_due_date date;
  v_valor_cents bigint;
  v_pago_em timestamptz;
  v_chave uuid;
  v_ja record;
  v_rota record;
  v_org uuid;
  v_contract record;
  v_pedido record;
  v_plano record;
  v_customer_local text;
  v_esperado_cents bigint;
  v_alarmes text[] := array[]::text[];
  v_payment_row_id uuid;
  v_periodo_inicio timestamptz;
  v_periodo_fim timestamptz;
  v_inicio_do_dia timestamptz;
  v_intervalo interval;
  v_estado_anterior text;
  v_fim_anterior timestamptz;
  v_plan_id_anterior uuid;
  v_cancel_anterior boolean;
  v_novo_fim timestamptz;
  v_novo_status text;
  v_sandbox_concede boolean;
  v_org_sandbox uuid;
  v_installment text := nullif(p_confirmacao->>'installment', '');
  v_total_parcelamento_cents bigint;
  v_comparado_cents bigint;
begin
  if p_ambiente not in ('sandbox', 'producao') then
    raise exception 'billing_ambiente_invalido' using errcode = '22023';
  end if;

  if v_payment_id is null then
    raise exception 'billing_payment_id_obrigatorio' using errcode = '22023';
  end if;

  if coalesce(v_status, '') not in ('CONFIRMED', 'RECEIVED', 'RECEIVED_IN_CASH') then
    raise exception 'billing_status_nao_confirma_pagamento' using errcode = '22023';
  end if;

  -- Correção (revisão F5, item 11): sandbox nunca concede numa instalação
  -- que não ligou billing_settings.asaas_sandbox_concede (nasce false): a
  -- homologação no sandbox de uma instalação de TESTE liga essa chave; uma
  -- instalação de PRODUÇÃO real nunca concede acesso por um "pagamento" de
  -- sandbox. Sai ANTES de qualquer idempotência, roteamento ou trava: nunca
  -- toca em contrato nem em tokens.
  if p_ambiente = 'sandbox' then
    select coalesce(asaas_sandbox_concede, false) into v_sandbox_concede
      from public.billing_settings where id = 1;
    if not coalesce(v_sandbox_concede, false) then
      select r.organization_id into v_org_sandbox
        from public.fn_billing_asaas_rotear_pagamento(p_ambiente, v_subscription, v_external_reference, v_payment_id) r
       where r.categoria in ('pedido', 'renovacao');
      return jsonb_build_object(
        'resultado', 'ignorado', 'organization_id', v_org_sandbox, 'payment_id', null, 'order_id', null,
        'alarmes', to_jsonb(array['sandbox_nao_concede']), 'erro_codigo', 'sandbox_nao_concede'
      );
    end if;
  end if;

  v_due_date := nullif(p_confirmacao->>'dueDate', '')::date;
  v_valor_cents := round(coalesce(
    (p_confirmacao->>'originalValue')::numeric,
    (p_confirmacao->>'value')::numeric
  ) * 100);
  v_pago_em := coalesce(
    (nullif(p_confirmacao->>'paymentDate', ''))::date::timestamp at time zone 'America/Sao_Paulo',
    (nullif(p_confirmacao->>'confirmedDate', ''))::date::timestamp at time zone 'America/Sao_Paulo',
    now()
  );
  v_chave := md5('HC:asaas:pay:' || v_payment_id)::uuid;

  -- (1) idempotência global, ANTES de qualquer trava (decisão 4/8/B1).
  select id, organization_id, order_id into v_ja
    from public.billing_payments
    where asaas_payment_id = v_payment_id;
  if found then
    return jsonb_build_object(
      'resultado', 'ja_aplicado', 'organization_id', v_ja.organization_id,
      'payment_id', v_ja.id, 'order_id', v_ja.order_id, 'alarmes', '[]'::jsonb
    );
  end if;

  -- (2) roteamento sem trava, só para decidir qual organização travar.
  select * into v_rota
    from public.fn_billing_asaas_rotear_pagamento(p_ambiente, v_subscription, v_external_reference, v_payment_id);

  if v_rota.categoria in ('outro_app', 'sem_vinculo') then
    return jsonb_build_object(
      'resultado', v_rota.categoria, 'organization_id', null,
      'payment_id', null, 'order_id', null, 'alarmes', '[]'::jsonb
    );
  end if;

  v_org := v_rota.organization_id;

  -- (3) travas na ordem fixa da decisão 12.
  perform pg_advisory_xact_lock(hashtextextended('billing:' || v_org::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('billing_assinatura:' || v_org::text, 0));

  select * into v_contract
    from public.billing_contracts
    where organization_id = v_org
    for update;

  if not found then
    return jsonb_build_object('resultado', 'sem_vinculo', 'organization_id', null, 'payment_id', null, 'order_id', null, 'alarmes', '[]'::jsonb);
  end if;

  -- (4) idempotência de novo, sob a trava.
  select id, organization_id, order_id into v_ja
    from public.billing_payments
    where asaas_payment_id = v_payment_id;
  if found then
    return jsonb_build_object(
      'resultado', 'ja_aplicado', 'organization_id', v_ja.organization_id,
      'payment_id', v_ja.id, 'order_id', v_ja.order_id, 'alarmes', '[]'::jsonb
    );
  end if;

  -- (5) roteamento REFEITO sob a trava (decisão 12/B5).
  select * into v_rota
    from public.fn_billing_asaas_rotear_pagamento(p_ambiente, v_subscription, v_external_reference, v_payment_id);

  if v_rota.categoria in ('outro_app', 'sem_vinculo') or v_rota.organization_id is distinct from v_org then
    return jsonb_build_object('resultado', 'sem_vinculo', 'organization_id', v_org, 'payment_id', null, 'order_id', null, 'alarmes', '[]'::jsonb);
  end if;

  -- (6) cliente confirmado tem que ser o vinculado a ESTA organização e a
  -- ESTE ambiente (decisão 6, última frase).
  if v_customer is not null then
    select asaas_customer_id into v_customer_local
      from public.billing_customers
      where organization_id = v_org and ambiente = p_ambiente;
    if v_customer_local is distinct from v_customer then
      return jsonb_build_object('resultado', 'divergente', 'organization_id', v_org, 'payment_id', null, 'order_id', null, 'alarmes', '[]'::jsonb);
    end if;
  end if;

  if v_rota.categoria = 'pedido' then
    select * into v_pedido
      from public.billing_orders
      where id = v_rota.pedido_id
      for update;

    if not found or (v_pedido.status = 'pago' and v_pedido.parcelas <= 1) then
      return jsonb_build_object('resultado', 'sem_vinculo', 'organization_id', v_org, 'payment_id', null, 'order_id', null, 'alarmes', '[]'::jsonb);
    end if;

    -- 0945 (D-177): parcela SEGUINTE de um parcelamento cujo pedido já está pago. O período foi
    -- concedido uma vez, pela primeira parcela confirmada; esta só entra em billing_payments, ligada
    -- ao pedido, com período nulo (como o pacote de tokens), e não mexe em contrato nem em tokens.
    -- Idempotente pelo asaas_payment_id (índice único) e confere que a cobrança é do MESMO parcelamento.
    if v_pedido.status = 'pago' then
      if v_installment is distinct from v_pedido.asaas_installment_id then
        return jsonb_build_object(
          'resultado', 'divergente', 'organization_id', v_org, 'payment_id', null, 'order_id', v_pedido.id,
          'alarmes', to_jsonb(array['parcela_de_outro_parcelamento'])
        );
      end if;

      begin
        insert into public.billing_payments (
          organization_id, contract_id, asaas_payment_id, gross_cents, status, paid_at,
          billing_period_start, billing_period_end, chave, nota, criado_por, origem, order_id
        ) values (
          v_org, v_contract.id, v_payment_id, v_valor_cents, v_status, v_pago_em,
          null, null, v_chave, 'Asaas: parcela do parcelamento', null, 'asaas', v_pedido.id
        )
        returning id into v_payment_row_id;
      exception when unique_violation then
        return jsonb_build_object('resultado', 'ja_aplicado', 'organization_id', v_org, 'payment_id', null, 'order_id', v_pedido.id, 'alarmes', '[]'::jsonb);
      end;

      -- 0947 (B4): o dinheiro da parcela entrou, mas o parcelamento já não existe no Asaas (removido
      -- por alguém). A parcela é registrada e o admin recebe o alarme.
      return jsonb_build_object(
        'resultado', 'aplicado', 'organization_id', v_org, 'payment_id', v_payment_row_id,
        'order_id', v_pedido.id,
        'alarmes', case
          when coalesce(p_confirmacao->>'parcelamento_removido', '') = 'true'
            then to_jsonb(array['parcelamento_removido_com_pagamento'])
          else '[]'::jsonb
        end
      );
    end if;

    -- 0947 (B4): parcela confirmada de um parcelamento que foi REMOVIDO no Asaas, com o pedido ainda
    -- aberto. Não há total para conferir e não se concede período sobre cobrança que o Asaas apagou:
    -- nada é gravado e o evento fecha divergente com o alarme parcelamento_removido_com_pagamento,
    -- para o admin decidir (o pagamento pode ter entrado).
    if v_pedido.parcelas > 1 and coalesce(p_confirmacao->>'parcelamento_removido', '') = 'true' then
      return jsonb_build_object(
        'resultado', 'divergente', 'organization_id', v_org, 'payment_id', null, 'order_id', v_pedido.id,
        'alarmes', to_jsonb(array['parcelamento_removido_com_pagamento'])
      );
    end if;

    -- (7) valor (decisão 7/M5) e prazo (decisão 4/A1). Pedido PARCELADO (0945, D-177): o valor da
    -- parcela nunca se compara com o preço do plano. Compara-se o TOTAL do parcelamento (GET
    -- /installments/{id}, que o processador manda em parcelamento_total) com o amount_cents do
    -- pedido, e confere que é o parcelamento do pedido e que tem o número de parcelas do pedido.
    v_esperado_cents := v_pedido.amount_cents;
    v_comparado_cents := v_valor_cents;
    if v_pedido.parcelas > 1 then
      v_total_parcelamento_cents := round((nullif(p_confirmacao->>'parcelamento_total', ''))::numeric * 100);
      if v_installment is null or v_total_parcelamento_cents is null then
        return jsonb_build_object(
          'resultado', 'aguardando', 'organization_id', v_org, 'payment_id', null, 'order_id', v_pedido.id,
          'alarmes', '[]'::jsonb, 'erro_codigo', 'billing_parcelamento_sem_total'
        );
      end if;
      if (v_pedido.asaas_installment_id is not null and v_pedido.asaas_installment_id is distinct from v_installment)
        or coalesce((nullif(p_confirmacao->>'parcelamento_parcelas', ''))::integer, 0) <> v_pedido.parcelas
      then
        return jsonb_build_object(
          'resultado', 'divergente', 'organization_id', v_org, 'payment_id', null, 'order_id', v_pedido.id,
          'alarmes', to_jsonb(array['parcelamento_diferente_do_pedido'])
        );
      end if;
      v_comparado_cents := v_total_parcelamento_cents;
    end if;
    if v_comparado_cents < v_esperado_cents then
      return jsonb_build_object('resultado', 'divergente', 'organization_id', v_org, 'payment_id', null, 'order_id', v_pedido.id, 'alarmes', '[]'::jsonb);
    end if;
    -- 0947 (M2): o período só é concedido com TODAS as parcelas confirmadas. O processador lista as
    -- parcelas do parcelamento (GET /installments/{id}/payments) e declara quantas estão CONFIRMED,
    -- RECEIVED ou RECEIVED_IN_CASH em parcelamento_confirmadas; o banco confere que são tantas quantas
    -- as parcelas do pedido. Antes disso o evento fica aguardando (nova tentativa com backoff, e a
    -- confirmação das outras parcelas também chega por evento). A contagem ausente conta como zero.
    if v_pedido.parcelas > 1
      and coalesce((nullif(p_confirmacao->>'parcelamento_confirmadas', ''))::integer, 0) < v_pedido.parcelas
    then
      return jsonb_build_object(
        'resultado', 'aguardando', 'organization_id', v_org, 'payment_id', null, 'order_id', v_pedido.id,
        'alarmes', '[]'::jsonb, 'erro_codigo', 'billing_parcelamento_parcelas_pendentes'
      );
    end if;
    if v_comparado_cents > v_esperado_cents then
      v_alarmes := v_alarmes || 'divergente_valor'::text;
    end if;
    -- 1026: pedido de assinatura vencido pago DENTRO do prazo da régua de cobrança (a fatura ainda valia) não é
    -- pago fora do prazo; depois do prazo, ou superado, continua sendo.
    if v_pedido.status not in ('criado', 'aguardando_pagamento', 'inconclusivo', 'processando')
      and not (
        v_pedido.tipo = 'assinatura'
        and v_pedido.status = 'vencido'
        and exists (
          select 1
            from public.fn_billing_pedidos_de_assinatura_em_aberto(v_pago_em, v_pedido.organization_id, v_pedido.id) a
           where not a.pode_remover
        )
      )
    then
      v_alarmes := v_alarmes || 'pago_fora_do_prazo'::text;
    end if;

    if v_pedido.tipo = 'pacote_tokens' then
      -- (8) pacote de tokens: insere PRIMEIRO (decisão 8/B1), período nulo
      -- (decisão 8, CHECK da 0909 já permite; confere o tipo do pedido aqui
      -- porque o CHECK da tabela não consegue), só credita se inseriu.
      begin
        insert into public.billing_payments (
          organization_id, contract_id, asaas_payment_id, gross_cents, status, paid_at,
          billing_period_start, billing_period_end, chave, nota, criado_por, origem, order_id
        ) values (
          v_org, v_contract.id, v_payment_id, v_valor_cents, v_status, v_pago_em,
          null, null, v_chave, 'Asaas: pacote de tokens', null, 'asaas', v_pedido.id
        )
        returning id into v_payment_row_id;
      exception when unique_violation then
        return jsonb_build_object('resultado', 'ja_aplicado', 'organization_id', v_org, 'payment_id', null, 'order_id', v_pedido.id, 'alarmes', '[]'::jsonb);
      end;

      perform public.fn_billing_creditar_tokens(v_org, v_pedido.tokens, v_pedido.id, v_pedido.amount_cents, 'Asaas', null);

      update public.billing_orders set status = 'pago', pago_em = now() where id = v_pedido.id;

      return jsonb_build_object(
        'resultado', 'aplicado', 'organization_id', v_org, 'payment_id', v_payment_row_id,
        'order_id', v_pedido.id, 'alarmes', to_jsonb(v_alarmes)
      );
    end if;

    -- tipo = assinatura: primeiro pagamento de cartão, OU cada ciclo do Pix
    -- semestral ou anual (decisão 2: Pix não tem assinatura Asaas, cada renovação é um
    -- pedido novo, roteado aqui como categoria=pedido, não renovacao).
    --
    -- Correção (revisão F5, item 4): contrato já com OUTRA assinatura Asaas
    -- viva (sem o marcador de encerramento) e DIFERENTE da desta cobrança
    -- nunca concede: seria duplicar a cobrança do cliente. fn_billing_criar_
    -- pedido (Tarefa 3) já bloqueia isso na CRIAÇÃO do pedido; esta é a
    -- defesa em profundidade na APLICAÇÃO (evento atrasado, corrida, ou uma
    -- duplicação criada por outro caminho).
    if v_contract.asaas_subscription_id is not null
      and v_contract.asaas_assinatura_encerrada_em is null
      and v_contract.asaas_subscription_id is distinct from v_subscription
    then
      return jsonb_build_object(
        'resultado', 'divergente', 'organization_id', v_org, 'payment_id', null, 'order_id', v_pedido.id,
        'alarmes', to_jsonb(array['assinatura_duplicada'])
      );
    end if;

    -- 1130 (D-253): assinatura da Stripe viva no contrato (empresa que passou a
    -- assinar pela Stripe com um pedido do Asaas ainda em aberto) também nunca
    -- concede: seriam duas assinaturas cobrando. Mesma resposta da duplicada do Asaas.
    if v_contract.stripe_subscription_id is not null
      and v_contract.stripe_assinatura_encerrada_em is null
    then
      return jsonb_build_object(
        'resultado', 'divergente', 'organization_id', v_org, 'payment_id', null, 'order_id', v_pedido.id,
        'alarmes', to_jsonb(array['assinatura_duplicada'])
      );
    end if;

    -- 0942: defesa em profundidade da recusa de troca de plano de fn_billing_criar_pedido. Se um
    -- pagamento de pedido de OUTRO plano chegar com período pago vigente (pedido criado antes de
    -- existir o período, evento atrasado, corrida), o plano não troca na hora: o contrato fica
    -- como está, nada é gravado e o admin recebe o alarme troca_de_plano_com_periodo_vigente.
    if v_contract.status = 'ativa'
      and v_contract.plan_id is distinct from v_pedido.plan_id
      and v_contract.current_period_end is not null
      and v_contract.current_period_end > now()
      and exists (
        select 1 from public.billing_payments p
         where p.organization_id = v_org
           and p.status in ('RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH')
           and p.billing_period_end > now()
           and not exists (
             select 1 from public.billing_payments r
              where r.estorna_pagamento_id = p.id and r.status = 'REFUNDED'
           )
      )
    then
      return jsonb_build_object(
        'resultado', 'divergente', 'organization_id', v_org, 'payment_id', null, 'order_id', v_pedido.id,
        'alarmes', to_jsonb(array['troca_de_plano_com_periodo_vigente'])
      );
    end if;

    if (v_pedido.metodo = 'PIX' or v_pedido.parcelas > 1) and v_pedido.ciclo in ('semiannual', 'yearly') then
      -- 0945 (D-177): o parcelamento do cartão (cobrança avulsa, sem assinatura) conta o período
      -- como o Pix: a primeira parcela confirmada concede os 6 ou 12 meses, uma vez só.
      -- Decisão 5, regra especial do Pix semestral e anual. Sem período pago a frente, o período
      -- começa no dia do pagamento e vai até o mesmo dia do ciclo seguinte MAIS UM DIA (limite
      -- exclusivo, a mesma conta do cartão: o último dia pago inclui o dia do vencimento). Com
      -- período pago a frente, o novo empilha: começa em current_period_end (que já é esse
      -- limite) e dura exatamente seis meses ou um ano, SEM o dia extra (0942: cada compra
      -- empilhada ganhava um dia de graça). Correção (revisão F5, item 13): paymentDate nulo usa
      -- o INÍCIO DO DIA em SP, nunca now() (que traria hora exata e quebraria a normalização de
      -- período sempre à meia-noite).
      v_inicio_do_dia := coalesce(
        (nullif(p_confirmacao->>'paymentDate', ''))::date,
        (now() at time zone 'America/Sao_Paulo')::date
      )::timestamp at time zone 'America/Sao_Paulo';
      v_intervalo := case v_pedido.ciclo when 'semiannual' then interval '6 months' else interval '1 year' end;
      if v_contract.current_period_end is not null and v_contract.current_period_end > v_inicio_do_dia then
        v_periodo_inicio := v_contract.current_period_end;
        v_periodo_fim := v_periodo_inicio + v_intervalo;
      else
        v_periodo_inicio := v_inicio_do_dia;
        v_periodo_fim := v_periodo_inicio + v_intervalo + interval '1 day';
      end if;
    else
      select periodo_inicio, periodo_fim into v_periodo_inicio, v_periodo_fim
        from public.fn_billing_asaas_periodo_do_ciclo(v_due_date, v_pedido.ciclo);
    end if;

    begin
      insert into public.billing_payments (
        organization_id, contract_id, asaas_payment_id, gross_cents, status, paid_at,
        billing_period_start, billing_period_end, chave, nota, criado_por, origem, order_id
      ) values (
        v_org, v_contract.id, v_payment_id, v_valor_cents, v_status, v_pago_em,
        v_periodo_inicio, v_periodo_fim, v_chave,
        case when v_pedido.parcelas > 1 then 'Asaas: assinatura parcelada' else 'Asaas: assinatura' end,
        null, 'asaas', v_pedido.id
      )
      returning id into v_payment_row_id;
    exception when unique_violation then
      return jsonb_build_object('resultado', 'ja_aplicado', 'organization_id', v_org, 'payment_id', null, 'order_id', v_pedido.id, 'alarmes', '[]'::jsonb);
    end;

    -- Decisão 8: só estende/troca de plano se o insert acima deu certo
    -- (chegamos até aqui, então deu). current_period_end = greatest(atual,
    -- fim), evento velho nunca encurta (decisão 5/B9). Correção (revisão F5,
    -- item 5): só volta a ativa quando o NOVO FIM é posterior a now(); o
    -- reprocesso de um evento velho, cujo período já passou, nunca ativa um
    -- contrato que devia continuar do jeito que estava.
    v_estado_anterior := v_contract.status;
    v_fim_anterior := v_contract.current_period_end;
    v_plan_id_anterior := v_contract.plan_id;
    v_novo_fim := greatest(v_contract.current_period_end, v_periodo_fim);
    v_novo_status := case when v_novo_fim > now() then 'ativa' else v_contract.status end;

    -- Correção (revisão F5, item 10): asaas_ambiente gravado JUNTO com
    -- asaas_subscription_id, no primeiro pagamento; fn_billing_asaas_rotear_
    -- pagamento (acima) só casa uma renovação do MESMO ambiente do evento.
    update public.billing_contracts
      set plan_id = v_pedido.plan_id,
          cycle = v_pedido.ciclo,
          gateway = 'asaas',
          -- 0942: cobrança avulsa (Pix) depois de encerrar a assinatura do cartão não leva o id da
          -- assinatura encerrada para o contrato: id e marcador saem juntos. Contrato sem
          -- assinatura continua sem (o ramo de assinatura viva diferente já saiu acima).
          asaas_subscription_id = case
            when v_subscription is not null then v_subscription
            when v_contract.asaas_assinatura_encerrada_em is not null then null
            else v_contract.asaas_subscription_id
          end,
          asaas_ambiente = p_ambiente,
          asaas_assinatura_encerrada_em = case
            when v_subscription is not null or v_contract.asaas_assinatura_encerrada_em is not null then null
            else v_contract.asaas_assinatura_encerrada_em
          end,
          cancel_at_period_end = false,
          -- 0942: o início do período do contrato nunca vai para o futuro (o Pix empilhado começa
          -- em current_period_end; o início do contrato continua o do período em andamento).
          current_period_start = case
            when v_periodo_inicio <= now() then v_periodo_inicio
            else least(coalesce(v_contract.current_period_start, now()), now())
          end,
          current_period_end = v_novo_fim,
          status = v_novo_status
      where id = v_contract.id;

    if v_estado_anterior <> v_novo_status then
      insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
      values (v_org, v_contract.id, 'estado', v_estado_anterior, v_novo_status, 'pay_primeiro_pagamento', null);
    end if;
    insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
    values (v_org, v_contract.id, 'periodo', v_fim_anterior::text, v_novo_fim::text, 'pay_primeiro_pagamento', null);
    if v_plan_id_anterior is distinct from v_pedido.plan_id then
      insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
      values (v_org, v_contract.id, 'plano', v_plan_id_anterior::text, v_pedido.plan_id::text, 'pay_primeiro_pagamento', null);
    end if;

    -- D-086 (0916): conta reativada por pagamento depois de um corte por estorno
    -- recupera a carência de uma conta normal.
    if v_estado_anterior = 'cancelada' and v_novo_status = 'ativa' then
      perform public.fn_billing_asaas_devolver_carencia(v_org, v_contract.id);
    end if;

    -- 0945: o pedido parcelado guarda o id do parcelamento que concedeu (quando o registro da cobrança
    -- ainda não o tinha gravado).
    update public.billing_orders
       set status = 'pago', pago_em = now(),
           asaas_installment_id = case when parcelas > 1 then coalesce(asaas_installment_id, v_installment) else asaas_installment_id end
     where id = v_pedido.id;

    return jsonb_build_object(
      'resultado', 'aplicado', 'organization_id', v_org, 'payment_id', v_payment_row_id,
      'order_id', v_pedido.id, 'alarmes', to_jsonb(v_alarmes)
    );
  end if;

  -- categoria = renovacao: contrato já com assinatura Asaas de cartão ativa,
  -- sem pedido nenhum envolvido.
  select * into v_plano from public.billing_plans where id = v_contract.plan_id;
  if not found then
    raise exception 'billing_plano_do_contrato_nao_encontrado' using errcode = 'P0002';
  end if;

  v_esperado_cents := case v_contract.cycle
    when 'yearly' then v_plano.price_yearly_cents
    when 'semiannual' then v_plano.price_semiannual_cents
    else v_plano.price_monthly_cents
  end;
  -- 0942: renovação com valor ABAIXO do preço do ciclo do contrato não estende o período
  -- (divergente, como o pedido de valor menor): o cliente pagou menos do que o ciclo custa e o
  -- admin decide. Valor acima segue concedendo com o alarme divergente_valor.
  if v_esperado_cents is not null and v_valor_cents < v_esperado_cents then
    return jsonb_build_object(
      'resultado', 'divergente', 'organization_id', v_org, 'payment_id', null, 'order_id', null,
      'alarmes', to_jsonb(array['renovacao_valor_abaixo_do_ciclo'])
    );
  end if;
  if v_esperado_cents is not null and v_valor_cents > v_esperado_cents then
    v_alarmes := v_alarmes || 'divergente_valor'::text;
  end if;

  select periodo_inicio, periodo_fim into v_periodo_inicio, v_periodo_fim
    from public.fn_billing_asaas_periodo_do_ciclo(v_due_date, coalesce(v_contract.cycle, 'monthly'));

  begin
    insert into public.billing_payments (
      organization_id, contract_id, asaas_payment_id, gross_cents, status, paid_at,
      billing_period_start, billing_period_end, chave, nota, criado_por, origem, order_id
    ) values (
      v_org, v_contract.id, v_payment_id, v_valor_cents, v_status, v_pago_em,
      v_periodo_inicio, v_periodo_fim, v_chave, 'Asaas: renovacao', null, 'asaas', null
    )
    returning id into v_payment_row_id;
  exception when unique_violation then
    return jsonb_build_object('resultado', 'ja_aplicado', 'organization_id', v_org, 'payment_id', null, 'order_id', null, 'alarmes', '[]'::jsonb);
  end;

  -- Correção (revisão F5, item 5): mesmo cuidado da branch acima, só volta a
  -- ativa quando o novo fim é posterior a now().
  v_estado_anterior := v_contract.status;
  v_fim_anterior := v_contract.current_period_end;
  v_cancel_anterior := v_contract.cancel_at_period_end;
  v_novo_fim := greatest(v_contract.current_period_end, v_periodo_fim);
  v_novo_status := case when v_novo_fim > now() then 'ativa' else v_contract.status end;

  update public.billing_contracts
    set current_period_start = greatest(v_contract.current_period_start, least(v_periodo_inicio, now())),
        current_period_end = v_novo_fim,
        status = v_novo_status,
        cancel_at_period_end = case when coalesce(p_confirmacao->>'assinatura_status', '') = 'ACTIVE' then false else cancel_at_period_end end
    where id = v_contract.id;

  if v_estado_anterior <> v_novo_status then
    insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
    values (v_org, v_contract.id, 'estado', v_estado_anterior, v_novo_status, 'pay_renovacao', null);
  end if;
  insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
  values (v_org, v_contract.id, 'periodo', v_fim_anterior::text, v_novo_fim::text, 'pay_renovacao', null);
  if v_cancel_anterior and coalesce(p_confirmacao->>'assinatura_status', '') = 'ACTIVE' then
    insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
    values (v_org, v_contract.id, 'cancelar_no_fim', 'true', 'false', 'pay_renovacao', null);
  end if;

  -- D-086 (0916): mesma devolução da carência do primeiro pagamento.
  if v_estado_anterior = 'cancelada' and v_novo_status = 'ativa' then
    perform public.fn_billing_asaas_devolver_carencia(v_org, v_contract.id);
  end if;

  return jsonb_build_object(
    'resultado', 'aplicado', 'organization_id', v_org, 'payment_id', v_payment_row_id,
    'order_id', null, 'alarmes', to_jsonb(v_alarmes)
  );
end;
$$;

comment on function public.fn_billing_asaas_aplicar_pagamento(jsonb, text) is
  '1130: assinatura da Stripe viva no contrato (stripe_subscription_id sem stripe_assinatura_encerrada_em) não concede o primeiro pagamento de pedido de assinatura (divergente, alarme assinatura_duplicada). 1026: pedido de assinatura vencido pago dentro do prazo da régua de cobrança (fn_billing_pedidos_de_assinatura_em_aberto sem pode_remover) não leva o alarme pago_fora_do_prazo. 0909, PARTE 7 (itens 4, 5, 10, 11, 13), redefinida na 0916 (D-086), na 0941 (D-176), na 0942 (auditoria do lote 15), na 0945 (parcelamento, D-177) e na 0947 (D-177, auditoria da parte 1). PARCELAMENTO (pedido com parcelas > 1, cobrança avulsa do cartão sem assinatura): cada parcela confirmada leva o externalReference do pedido e o id do parcelamento em p_confirmacao.installment. A PRIMEIRA parcela confirmada concede o período, uma vez por parcelamento, mas SÓ quando todas as parcelas do pedido estão confirmadas (0947: parcelamento_confirmadas, declarado pelo processador depois de listar as parcelas no Asaas, tem de ser pelo menos parcelas do pedido; senão aguardando, billing_parcelamento_parcelas_pendentes), com a conta do Pix (6 ou 12 meses a partir do dia do pagamento mais um dia, ou empilhando a partir de current_period_end sem o dia extra), e fecha o pedido. A conferência de valor NÃO compara o valor da parcela com o preço: compara parcelamento_total (GET /installments/{id}, em reais) com billing_orders.amount_cents, e recusa (divergente) parcelamento de outro id ou com número de parcelas diferente do pedido; sem installment ou sem parcelamento_total devolve aguardando (billing_parcelamento_sem_total) para o processador tentar de novo. As parcelas SEGUINTES (pedido já pago) entram em billing_payments ligadas ao pedido, com período nulo e a nota Asaas: parcela do parcelamento, sem mexer em contrato nem em tokens; idempotentes pelo asaas_payment_id, e parcela de outro parcelamento é divergente (parcela_de_outro_parcelamento). Parcelamento removido no Asaas com parcela confirmada (parcelamento_removido, 0947): pedido aberto não concede e fecha divergente, pedido já pago registra a parcela, os dois com o alarme parcelamento_removido_com_pagamento. Pix semestral soma 6 meses e Pix anual 1 ano; o Pix que começa no dia do pagamento leva um dia a mais (limite exclusivo, como o cartão) e o Pix EMPILHADO sobre período pago a frente começa em current_period_end e dura exatamente 6 meses ou 1 ano, sem o dia extra. O início do período do contrato nunca é gravado no futuro. Pedido de OUTRO plano com período pago vigente não troca o plan_id (divergente, alarme troca_de_plano_com_periodo_vigente, nada gravado). A renovação confere o valor contra o preço do ciclo do contrato (mensal, semestral ou anual): abaixo do preço não estende o período (divergente, alarme renovacao_valor_abaixo_do_ciclo), acima concede com divergente_valor. Cobrança avulsa depois de encerrar a assinatura do cartão limpa o id e o marcador da assinatura encerrada. Devolução da carência quando o pagamento reativa um contrato cancelado (fn_billing_asaas_devolver_carencia). Sandbox só concede com billing_settings.asaas_sandbox_concede ligada, checado antes de tudo; contrato com outra assinatura Asaas viva e diferente não concede (alarme assinatura_duplicada); status ativa só quando o novo current_period_end é posterior a now(); asaas_ambiente gravado com asaas_subscription_id no primeiro pagamento; Pix com paymentDate nulo usa o início do dia em America/Sao_Paulo.';

revoke execute on function public.fn_billing_asaas_aplicar_pagamento(jsonb, text) from public, anon, authenticated, service_role;

-- ── 10. Estorno total e disputa perdida da Stripe cortam o plano (D-086) ──
--
-- Decisão do dono do produto (04/12): o estorno total pela Stripe corta o plano
-- na hora, igual ao Asaas (D-086), e a disputa perdida conta como estorno total.
-- O corte do Asaas (fn_billing_asaas_cortar_por_estorno_total) era preso aos ids
-- do Asaas: o recálculo do período com pagamentos empilhados, o cancelamento do
-- contrato e os tokens do plano saem para fn_billing_cortar_contrato_por_estorno,
-- que os dois gateways chamam. A função do Asaas mantém assinatura, retornos e
-- alarmes; só delega a parte comum.

create or replace function public.fn_billing_cortar_contrato_por_estorno(
  p_org uuid,
  p_contract_id uuid,
  p_excluir_asaas_payment_id text,
  p_excluir_pagamento uuid,
  p_motivo text,
  p_rotulo text
)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ciclo date := public.fn_billing_ciclo_de(now());
  v_contract record;
  v_fim_novo timestamptz;
  v_fim_restante timestamptz;
  v_carencia_nova timestamptz;
  v_creditado_real bigint;
  v_consumido_real bigint;
  v_retirar bigint;
  v_corte integer;
  v_linhas integer;
begin
  select * into v_contract
    from public.billing_contracts
    where id = p_contract_id and organization_id = p_org
    for update;

  if not found then
    return null;
  end if;

  -- 0942: pagamentos empilhados (Pix a frente, renovação adiantada). A cobertura que sobra
  -- depois deste estorno é o maior fim de período entre os pagamentos NÃO estornados. Enquanto
  -- esse fim estiver no futuro, o cliente ainda tem período pago: o contrato só ENCURTA para
  -- ele (nunca estende), nada é cancelado e os tokens do mês ficam. Só quando nenhum
  -- pagamento restante cobre o futuro vale o corte inteiro abaixo.
  select max(p.billing_period_end) into v_fim_restante
    from public.billing_payments p
    where p.organization_id = p_org
      and (p_excluir_asaas_payment_id is null or p.asaas_payment_id is distinct from p_excluir_asaas_payment_id)
      and (p_excluir_pagamento is null or p.id <> p_excluir_pagamento)
      and p.status in ('RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH')
      and p.billing_period_end is not null
      and not exists (
        select 1 from public.billing_payments r
        where r.estorna_pagamento_id = p.id and r.status = 'REFUNDED'
      );

  if v_fim_restante > now() then
    v_fim_novo := least(coalesce(v_contract.current_period_end, v_fim_restante), v_fim_restante);
    if v_contract.current_period_end is not distinct from v_fim_novo then
      return 'estorno_de_periodo_antigo';
    end if;

    update public.billing_contracts set current_period_end = v_fim_novo where id = v_contract.id;
    insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
    values (p_org, v_contract.id, 'periodo', v_contract.current_period_end::text, v_fim_novo::text, p_motivo, null);

    return 'estorno_encurtou_periodo';
  end if;

  v_fim_novo := least(coalesce(v_contract.current_period_end, now()), now());
  -- Quem estornou não tem carência: o modo leitura vale na hora (quando a plataforma
  -- está em bloquear). Só antecipa, nunca adia uma carência que já venceu. Um novo
  -- pagamento devolve a carência (fn_billing_asaas_devolver_carencia).
  v_carencia_nova := least(coalesce(v_contract.bloqueio_a_partir_de, now()), now());

  update public.billing_contracts
     set status = 'cancelada',
         current_period_end = v_fim_novo,
         cancel_at_period_end = true,
         bloqueio_a_partir_de = v_carencia_nova
   where id = v_contract.id;

  if v_contract.status <> 'cancelada' then
    insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
    values (p_org, v_contract.id, 'estado', v_contract.status, 'cancelada', p_motivo, null);
  end if;
  if v_contract.current_period_end is distinct from v_fim_novo then
    insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
    values (p_org, v_contract.id, 'periodo', v_contract.current_period_end::text, v_fim_novo::text, p_motivo, null);
  end if;
  if not coalesce(v_contract.cancel_at_period_end, false) then
    insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
    values (p_org, v_contract.id, 'cancelar_no_fim', 'false', 'true', p_motivo, null);
  end if;
  if v_contract.bloqueio_a_partir_de is distinct from v_carencia_nova then
    insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
    values (p_org, v_contract.id, 'carencia', v_contract.bloqueio_a_partir_de::text, v_carencia_nova::text, p_motivo, null);
  end if;

  -- Tokens do plano no ciclo atual: zera pelo livro-caixa. O lançamento de corte só
  -- existe quando o plano JÁ foi concedido neste ciclo (chave plano:<ciclo>): sem
  -- concessão, não há o que zerar e o pagamento seguinte concede normalmente; com ela,
  -- o lançamento numera o corte para a reconcessão de fn_billing_garantir_concessoes
  -- saber que o mesmo ciclo precisa de um crédito novo depois de um novo pagamento.
  perform pg_advisory_xact_lock(hashtextextended('billing_tokens:' || p_org::text, 0));

  if exists (
    select 1 from public.billing_token_ledger
    where organization_id = p_org and chave = 'plano:' || to_char(v_ciclo, 'YYYY-MM-DD')
  ) then
    -- Saldo do plano no ciclo pelo livro-caixa, a mesma soma do conferidor de carteira.
    select coalesce(sum(tokens), 0) into v_creditado_real
      from public.billing_token_ledger
      where organization_id = p_org and fonte = 'plano'
        and (chave = 'plano:' || to_char(v_ciclo, 'YYYY-MM-DD')
             or (chave like 'ajuste:%' and ciclo is not distinct from v_ciclo));

    select coalesce(sum(-tokens), 0) into v_consumido_real
      from public.billing_token_ledger
      where organization_id = p_org and fonte = 'plano' and chave like 'consumo:%' and ciclo = v_ciclo;

    v_retirar := greatest(v_creditado_real - v_consumido_real, 0);

    v_corte := 1;
    while exists (
      select 1 from public.billing_token_ledger
      where organization_id = p_org
        and chave = 'ajuste:estorno-plano:' || to_char(v_ciclo, 'YYYY-MM-DD') || ':' || v_corte::text
    ) loop
      v_corte := v_corte + 1;
    end loop;

    insert into public.billing_token_ledger (organization_id, fonte, tokens, chave, ciclo, nota)
    values (
      p_org, 'plano', -v_retirar,
      'ajuste:estorno-plano:' || to_char(v_ciclo, 'YYYY-MM-DD') || ':' || v_corte::text, v_ciclo,
      p_rotulo || ': tokens do plano do ciclo zerados'
    )
    on conflict (organization_id, chave) do nothing;

    get diagnostics v_linhas = row_count;
    if v_linhas > 0 then
      update public.billing_token_wallets
         set creditado = v_creditado_real - v_retirar, updated_at = now()
       where organization_id = p_org and fonte = 'plano' and ciclo = v_ciclo;
    end if;
  end if;

  -- O aviso "Assinatura cancelada" da Central (dedup própria, nunca lança).
  perform public.fn_billing_avisar_assinatura(p_org);

  return 'estorno_cortou_acesso';
end;
$$;

comment on function public.fn_billing_cortar_contrato_por_estorno(uuid, uuid, text, uuid, text, text) is
  '1130 (D-086): a parte comum do corte do estorno total, chamada por fn_billing_asaas_cortar_por_estorno_total e por fn_billing_stripe_cortar_por_estorno DEPOIS de cada uma decidir que o pagamento estornado sustenta o período vigente do contrato. Recalcula a cobertura que sobra (maior fim de período entre os pagamentos recebidos e não estornados, fora o estornado: p_excluir_asaas_payment_id pelo id do Asaas, p_excluir_pagamento pelo id da linha). Cobertura no futuro: só ENCURTA o período (estorno_encurtou_periodo; estorno_de_periodo_antigo quando nada muda). Senão cancela o contrato na hora (status cancelada, fim do período em now(), cancel_at_period_end ligado, bloqueio_a_partir_de antecipado para now()), zera os tokens do plano do ciclo por lançamento negativo ajuste:estorno-plano:<ciclo>:<n> (só com a concessão plano:<ciclo> no livro-caixa; nota p_rotulo) e avisa a Central (estorno_cortou_acesso). Eventos do contrato com motivo p_motivo (estorno_asaas ou estorno_stripe). Nunca chama gateway. Interna: deny-all.';

revoke execute on function public.fn_billing_cortar_contrato_por_estorno(uuid, uuid, text, uuid, text, text) from public, anon, authenticated, service_role;

-- O corte do Asaas: mesmo corpo da 0942 até a decisão do período vigente; a
-- parte comum mora em fn_billing_cortar_contrato_por_estorno. Assinatura,
-- retornos e alarmes iguais (remover_assinatura_pendente depois do encurtou ou
-- do cortou, quando a cobrança é de assinatura).
create or replace function public.fn_billing_asaas_cortar_por_estorno_total(
  p_org uuid,
  p_payment_id text,
  p_subscription text,
  p_pedido_id uuid,
  p_periodo_inicio timestamptz,
  p_periodo_fim timestamptz,
  p_concedeu boolean
)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_tipo text;
  v_tokens_pacote bigint;
  v_contract record;
  v_creditado_real bigint;
  v_consumido_real bigint;
  v_retirar bigint;
  v_linhas integer;
  v_base text;
begin
  if p_pedido_id is not null then
    select tipo, tokens into v_tipo, v_tokens_pacote
      from public.billing_orders
      where id = p_pedido_id and organization_id = p_org;
  end if;

  -- B. Pacote de tokens: saem só os tokens dele que ainda restarem.
  if v_tipo = 'pacote_tokens' then
    if not p_concedeu then
      return null;
    end if;

    perform pg_advisory_xact_lock(hashtextextended('billing_tokens:' || p_org::text, 0));

    if not exists (
      select 1 from public.billing_token_ledger
      where organization_id = p_org and chave = 'credito:' || p_pedido_id::text
    ) then
      return null;
    end if;

    -- Saldo avulso pelo livro-caixa: créditos e ajustes sem ciclo, menos o consumo.
    select coalesce(sum(tokens), 0) into v_creditado_real
      from public.billing_token_ledger
      where organization_id = p_org and fonte = 'avulso'
        and (chave like 'credito:%' or (chave like 'ajuste:%' and ciclo is null));

    select coalesce(sum(-tokens), 0) into v_consumido_real
      from public.billing_token_ledger
      where organization_id = p_org and fonte = 'avulso' and chave like 'consumo:%';

    v_retirar := least(coalesce(v_tokens_pacote, 0), greatest(v_creditado_real - v_consumido_real, 0));

    insert into public.billing_token_ledger (organization_id, fonte, tokens, chave, ciclo, nota)
    values (
      p_org, 'avulso', -v_retirar, 'ajuste:estorno:' || p_pedido_id::text, null,
      'Estorno total no Asaas (' || p_payment_id || '): tokens do pacote retirados'
    )
    on conflict (organization_id, chave) do nothing;

    get diagnostics v_linhas = row_count;
    if v_linhas > 0 then
      update public.billing_token_wallets
         set creditado = v_creditado_real - v_retirar, updated_at = now()
       where organization_id = p_org and fonte = 'avulso' and ciclo is null;
    end if;

    return 'estorno_removeu_tokens_do_pacote';
  end if;

  -- A. Assinatura (pedido do tipo assinatura ou renovação sem pedido).
  select * into v_contract
    from public.billing_contracts
    where organization_id = p_org
    for update;

  if not found then
    return null;
  end if;

  if not p_concedeu then
    if p_subscription is null then
      return null;
    end if;
    if v_contract.asaas_subscription_id is distinct from p_subscription then
      return 'remover_assinatura_pendente';
    end if;
    return 'estorno_de_periodo_antigo';
  end if;

  -- Só corta quando o contrato depende DESTA cobrança: a assinatura é a do contrato (ou,
  -- sem assinatura no Asaas, o contrato não tem assinatura viva) E o pagamento é o do
  -- período vigente. Cobrança antiga só alarma.
  if p_subscription is not null then
    if v_contract.asaas_subscription_id is distinct from p_subscription then
      return 'estorno_de_periodo_antigo';
    end if;
  elsif v_contract.asaas_subscription_id is not null and v_contract.asaas_assinatura_encerrada_em is null then
    return 'estorno_de_periodo_antigo';
  end if;

  if not public.fn_billing_asaas_estorno_do_periodo_vigente(p_org, p_payment_id, p_periodo_inicio, p_periodo_fim) then
    return 'estorno_de_periodo_antigo';
  end if;

  v_base := public.fn_billing_cortar_contrato_por_estorno(
    p_org, v_contract.id, p_payment_id, null, 'estorno_asaas',
    'Estorno total no Asaas (' || p_payment_id || ')'
  );

  if v_base in ('estorno_encurtou_periodo', 'estorno_cortou_acesso') and p_subscription is not null then
    return v_base || ',remover_assinatura_pendente';
  end if;
  return v_base;
end;
$$;

comment on function public.fn_billing_asaas_cortar_por_estorno_total(uuid, text, text, uuid, timestamptz, timestamptz, boolean) is
  '0916 (D-086), redefinida na 0942 e na 1130 (a parte comum do corte saiu para fn_billing_cortar_contrato_por_estorno, sem mudar retornos nem alarmes): o corte do estorno total do Asaas, chamada só por fn_billing_asaas_aplicar_estorno, na mesma transação que grava a linha REFUNDED. Pacote de tokens: retira do saldo avulso (calculado pelo livro-caixa) o menor entre os tokens do pedido e o saldo, por lançamento negativo ajuste:estorno:<pedido>, só quando o crédito do pedido existe. Assinatura: só mexe quando o contrato depende da cobrança (mesma assinatura, ou Pix sem assinatura viva) E o pagamento é o do período vigente (fn_billing_asaas_estorno_do_periodo_vigente). Com pagamentos empilhados (0942), recalcula o fim do período como o maior fim entre os pagamentos não estornados: se ele ainda está no futuro, só ENCURTA o período (alarme estorno_encurtou_periodo, evento periodo com motivo estorno_asaas, nada cancelado, tokens intactos, remover_assinatura_pendente quando a cobrança era de assinatura); se nenhum pagamento restante cobre o futuro, pede a remoção da assinatura pelo alarme remover_assinatura_pendente, cancela o contrato na hora (status cancelada, fim do período em now(), cancel_at_period_end ligado, bloqueio_a_partir_de antecipado para now(), eventos com motivo estorno_asaas) e zera os tokens do plano do ciclo (saldo pelo livro-caixa) por lançamento negativo ajuste:estorno-plano:<ciclo>:<n>. Cobrança antiga só devolve estorno_de_periodo_antigo. p_concedeu falso (original reconstruído pelo estorno, M2) não retira nada. Interna: deny-all.';

revoke execute on function public.fn_billing_asaas_cortar_por_estorno_total(uuid, text, text, uuid, timestamptz, timestamptz, boolean) from public, anon, authenticated, service_role;

-- A régua do período vigente do Asaas (fn_billing_asaas_estorno_do_periodo_vigente,
-- 0916) pelo id da LINHA do pagamento: o pagamento sustenta o período vigente
-- quando o fim dele é o do contrato, ou quando ele cobre agora e nenhum outro
-- pagamento recebido e não estornado vai além dele.
create or replace function public.fn_billing_stripe_estorno_do_periodo_vigente(p_org uuid, p_pagamento uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_inicio timestamptz;
  v_fim_pago timestamptz;
  v_fim timestamptz;
begin
  select billing_period_start, billing_period_end into v_inicio, v_fim_pago
    from public.billing_payments
    where id = p_pagamento and organization_id = p_org;

  if v_fim_pago is null then
    return false;
  end if;

  select current_period_end into v_fim
    from public.billing_contracts
    where organization_id = p_org;

  if v_fim is not distinct from v_fim_pago then
    return true;
  end if;

  if v_inicio is null or v_inicio > now() or now() >= v_fim_pago then
    return false;
  end if;

  return not exists (
    select 1 from public.billing_payments p
    where p.organization_id = p_org
      and p.id <> p_pagamento
      and p.status in ('RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH')
      and p.billing_period_end > v_fim_pago
      and not exists (
        select 1 from public.billing_payments r
        where r.estorna_pagamento_id = p.id and r.status = 'REFUNDED'
      )
  );
end;
$$;

comment on function public.fn_billing_stripe_estorno_do_periodo_vigente(uuid, uuid) is
  '1130 (D-086): a régua de fn_billing_asaas_estorno_do_periodo_vigente pelo id da linha do pagamento (billing_payments.id): verdadeiro quando o fim do período do pagamento é o current_period_end do contrato, ou quando o pagamento cobre agora e nenhum outro pagamento recebido e não estornado termina depois dele. Interna: deny-all.';

revoke execute on function public.fn_billing_stripe_estorno_do_periodo_vigente(uuid, uuid) from public, anon, authenticated, service_role;

-- O corte do estorno total da Stripe (charge.refunded total ou disputa perdida),
-- chamado por fn_billing_stripe_aplicar_evento depois de gravar a linha REFUNDED.
-- Só corta quando o contrato depende do pagamento: a assinatura da fatura é a do
-- contrato E o pagamento sustenta o período vigente. Pede o cancelamento da
-- assinatura gravando stripe_cancelamento_pedido_em e devolvendo a assinatura do
-- CONTRATO em cancelar_assinatura: quem chama a Stripe é a aplicação.
create or replace function public.fn_billing_stripe_cortar_por_estorno(p_org uuid, p_pagamento uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_sub_do_pagamento text;
  v_invoice text;
  v_contract record;
  v_corte text;
  v_cancelar text;
begin
  select stripe_subscription_id, stripe_invoice_id into v_sub_do_pagamento, v_invoice
    from public.billing_payments
    where id = p_pagamento and organization_id = p_org and origem = 'stripe';

  if not found then
    return jsonb_build_object('corte', null, 'cancelar_assinatura', null);
  end if;

  select * into v_contract
    from public.billing_contracts
    where organization_id = p_org
    for update;

  if not found then
    return jsonb_build_object('corte', null, 'cancelar_assinatura', null);
  end if;

  if v_sub_do_pagamento is null
    or v_contract.stripe_subscription_id is distinct from v_sub_do_pagamento
    or not public.fn_billing_stripe_estorno_do_periodo_vigente(p_org, p_pagamento)
  then
    return jsonb_build_object('corte', 'estorno_de_periodo_antigo', 'cancelar_assinatura', null);
  end if;

  v_corte := public.fn_billing_cortar_contrato_por_estorno(
    p_org, v_contract.id, null, p_pagamento, 'estorno_stripe',
    'Estorno total na Stripe (' || coalesce(v_invoice, p_pagamento::text) || ')'
  );

  if v_corte in ('estorno_encurtou_periodo', 'estorno_cortou_acesso')
    and v_contract.stripe_assinatura_encerrada_em is null
  then
    update public.billing_contracts
       set stripe_cancelamento_pedido_em = coalesce(stripe_cancelamento_pedido_em, now())
     where id = v_contract.id;
    v_cancelar := v_contract.stripe_subscription_id;
  end if;

  return jsonb_build_object('corte', v_corte, 'cancelar_assinatura', v_cancelar);
end;
$$;

comment on function public.fn_billing_stripe_cortar_por_estorno(uuid, uuid) is
  '1130 (D-086, decisão de 04/12): o corte do estorno total da Stripe (charge.refunded total ou charge.dispute.closed perdida), chamado só por fn_billing_stripe_aplicar_evento na mesma transação que grava a linha REFUNDED. Só corta quando a assinatura da fatura (billing_payments.stripe_subscription_id) é a do contrato E o pagamento sustenta o período vigente (fn_billing_stripe_estorno_do_periodo_vigente); senão devolve corte estorno_de_periodo_antigo. O corte é fn_billing_cortar_contrato_por_estorno (motivo estorno_stripe): encurta o período com pagamentos empilhados ou cancela o contrato e zera os tokens do plano. Encurtou ou cortou com a assinatura ainda viva: grava stripe_cancelamento_pedido_em e devolve cancelar_assinatura (a assinatura do contrato) para a aplicação cancelar na Stripe (DELETE /subscriptions/{id}); o banco nunca chama a Stripe. Interna: deny-all.';

revoke execute on function public.fn_billing_stripe_cortar_por_estorno(uuid, uuid) from public, anon, authenticated, service_role;

-- A nova tentativa própria do cancelamento pedido pelo estorno total (D-086),
-- sem depender só da reentrega da Stripe: a conciliação da aplicação
-- (lib/billing/stripe/conciliar.ts) lista os contratos cancelados com o pedido
-- pendente, cancela na Stripe e fecha aqui. O banco nunca chama a Stripe.
create or replace function public.fn_billing_stripe_cancelamentos_pendentes(p_modo text, p_limite integer)
returns table (organization_id uuid, stripe_subscription_id text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select c.organization_id, c.stripe_subscription_id
    from public.billing_contracts c
   where c.stripe_cancelamento_pedido_em is not null
     and c.stripe_assinatura_encerrada_em is null
     and c.stripe_subscription_id is not null
     and exists (
       select 1 from public.billing_stripe_clientes bsc
        where bsc.organization_id = c.organization_id and bsc.modo = p_modo
     )
   order by c.stripe_cancelamento_ultima_tentativa_em nulls first, c.stripe_cancelamento_pedido_em, c.organization_id
   limit greatest(coalesce(p_limite, 0), 0);
$$;

comment on function public.fn_billing_stripe_cancelamentos_pendentes(text, integer) is
  '1130 (D-086): contratos com o pedido de cancelamento da assinatura na Stripe pendente (stripe_cancelamento_pedido_em preenchido, stripe_assinatura_encerrada_em nulo), em qualquer status (o corte que falhou e o período encurtado deixam o contrato ativa), e customer da Stripe do modo dado. Fila pela última tentativa que falhou (nulos primeiro), depois pelo pedido mais antigo. Lida pela conciliação da aplicação, que cancela na Stripe e fecha com fn_billing_stripe_marcar_cancelamento_feito. Contrato sem pedido nunca entra. Só service_role.';

revoke execute on function public.fn_billing_stripe_cancelamentos_pendentes(text, integer) from public, anon, authenticated;
grant execute on function public.fn_billing_stripe_cancelamentos_pendentes(text, integer) to service_role;

create or replace function public.fn_billing_stripe_marcar_cancelamento_feito(p_org uuid, p_sub text)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_contract record;
begin
  perform pg_advisory_xact_lock(hashtextextended('billing:' || p_org::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('billing_assinatura:' || p_org::text, 0));

  select * into v_contract from public.billing_contracts where organization_id = p_org for update;
  if not found or v_contract.stripe_subscription_id is distinct from p_sub then
    return 'nao_confere';
  end if;
  if v_contract.stripe_assinatura_encerrada_em is not null then
    return 'ja_encerrada';
  end if;
  if v_contract.stripe_cancelamento_pedido_em is null then
    return 'sem_pedido';
  end if;

  update public.billing_contracts
     set cancel_at_period_end = true,
         stripe_assinatura_encerrada_em = now()
   where id = v_contract.id;
  if not coalesce(v_contract.cancel_at_period_end, false) then
    insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
    values (p_org, v_contract.id, 'cancelar_no_fim', 'false', 'true', 'stripe_cancelamento_conciliado', null);
  end if;
  return 'marcado';
end;
$$;

comment on function public.fn_billing_stripe_marcar_cancelamento_feito(uuid, text) is
  '1130 (D-086): fecha o pedido de cancelamento da assinatura na Stripe depois que a conciliação da aplicação confirmou o cancelamento (DELETE feito, ou a assinatura relida já canceled/incomplete_expired): grava stripe_assinatura_encerrada_em e liga cancel_at_period_end, como o customer.subscription.deleted. Só quando a assinatura é a do contrato (senão nao_confere), ainda não encerrada (ja_encerrada) e com o pedido pendente (sem_pedido). Só service_role.';

revoke execute on function public.fn_billing_stripe_marcar_cancelamento_feito(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_billing_stripe_marcar_cancelamento_feito(uuid, text) to service_role;

create or replace function public.fn_billing_stripe_registrar_falha_de_cancelamento(p_org uuid, p_sub text)
returns integer
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_tentativas integer;
begin
  update public.billing_contracts
     set stripe_cancelamento_tentativas = stripe_cancelamento_tentativas + 1,
         stripe_cancelamento_ultima_tentativa_em = now()
   where organization_id = p_org
     and stripe_subscription_id = p_sub
     and stripe_cancelamento_pedido_em is not null
     and stripe_assinatura_encerrada_em is null
  returning stripe_cancelamento_tentativas into v_tentativas;
  return coalesce(v_tentativas, 0);
end;
$$;

comment on function public.fn_billing_stripe_registrar_falha_de_cancelamento(uuid, text) is
  '1130 (D-086): registra uma tentativa da conciliação que falhou ao cancelar na Stripe a assinatura do pedido pendente: soma stripe_cancelamento_tentativas e grava stripe_cancelamento_ultima_tentativa_em (a fila anda por ela). Devolve as falhas seguidas, ou 0 quando o contrato já não tem esta assinatura com o pedido pendente. Só service_role.';

revoke execute on function public.fn_billing_stripe_registrar_falha_de_cancelamento(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_billing_stripe_registrar_falha_de_cancelamento(uuid, text) to service_role;

-- A devolução da carência (0916) vale também para o corte da Stripe: o novo
-- pagamento devolve a carência que o estorno zerou, em qualquer gateway.
create or replace function public.fn_billing_asaas_devolver_carencia(p_org uuid, p_contract_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_motivo text;
  v_antes timestamptz;
  v_depois timestamptz;
  v_modo text;
  v_dias integer;
begin
  select motivo into v_motivo
    from public.billing_contract_eventos
    where contract_id = p_contract_id and tipo = 'carencia'
    order by criado_em desc
    limit 1;

  if v_motivo is null or v_motivo not in ('estorno_asaas', 'estorno_stripe') then
    return;
  end if;

  select bloqueio_a_partir_de into v_antes
    from public.billing_contracts
    where id = p_contract_id;

  update public.billing_contracts set bloqueio_a_partir_de = null where id = p_contract_id;

  select modo, carencia_dias into v_modo, v_dias
    from public.billing_settings
    where id = 1;

  if v_modo = 'bloquear' then
    perform public.fn_billing_dar_carencia(p_contract_id, v_dias);
  end if;

  select bloqueio_a_partir_de into v_depois
    from public.billing_contracts
    where id = p_contract_id;

  insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
  values (p_org, p_contract_id, 'carencia', v_antes::text, v_depois::text, 'reativacao_por_pagamento', null);
end;
$$;

comment on function public.fn_billing_asaas_devolver_carencia(uuid, uuid) is
  '0916 (D-086), redefinida na 1130 (o corte da Stripe também): chamada por fn_billing_asaas_aplicar_pagamento e por fn_billing_stripe_aplicar_evento quando um pagamento reativa um contrato cancelado. Se a última mudança de carência do contrato foi a do estorno (motivo estorno_asaas ou estorno_stripe), apaga o bloqueio_a_partir_de e, com billing_settings.modo em bloquear, dá a carência de conta nova (fn_billing_dar_carencia, carencia_dias); fora de bloquear deixa nulo. Grava evento carencia com motivo reativacao_por_pagamento. Não mexe em contrato cuja carência não veio do estorno. Interna: deny-all.';

revoke execute on function public.fn_billing_asaas_devolver_carencia(uuid, uuid) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'agent_worker') then
    execute 'revoke all on public.billing_stripe_clientes, public.billing_stripe_eventos from agent_worker';
    execute 'revoke execute on function public.fn_billing_stripe_vincular_cliente(uuid, text, text, uuid), public.fn_billing_stripe_aplicar_evento(text, text, text, jsonb), public.fn_billing_protege_assinatura_stripe(), public.fn_billing_pedido_respeita_provedor(), public.fn_billing_periodo_pago_vigente(uuid), public.fn_billing_impedimento_de_troca_de_gateway(uuid), public.fn_billing_cortar_contrato_por_estorno(uuid, uuid, text, uuid, text, text), public.fn_billing_stripe_estorno_do_periodo_vigente(uuid, uuid), public.fn_billing_stripe_cortar_por_estorno(uuid, uuid), public.fn_billing_stripe_cancelamentos_pendentes(text, integer), public.fn_billing_stripe_marcar_cancelamento_feito(uuid, text), public.fn_billing_stripe_registrar_falha_de_cancelamento(uuid, text) from agent_worker';
  end if;
end
$$;
