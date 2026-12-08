-- manifest: o pagamento dos planos pela Stripe aceita cupom de desconto (promotion code) criado no painel da Stripe da plataforma: os pisos de compra e de renovação de fn_billing_stripe_aplicar_evento comparam o valor antes do desconto quando o desconto fecha a conta, a fatura zerada por cupom de 100% concede, e billing_payments aceita gross_cents = 0 só na linha RECEIVED da Stripe
--
-- Por que o desconto é dado confiável. O checkout (lib/billing/stripe/checkout.ts)
-- é criado pelo SERVIDOR com allow_promotion_codes=true: o assinante só digita
-- um código que exista na conta Stripe da PRÓPRIA plataforma, criado pelo dono
-- no painel dela; não há como ele inventar desconto. Os valores (amount_paid,
-- total_excluding_tax, total_discount_amounts) vêm do objeto da fatura dentro
-- do evento invoice.paid, cuja assinatura HMAC o servidor confere antes de
-- chamar esta função (lib/billing/stripe/webhook.ts); é a mesma origem e a
-- mesma confiança do valor_cents que esta função já usava. A fatura não é
-- relida da Stripe (só a assinatura é).
--
-- A regra. O servidor manda, além de valor_cents (amount_paid, o que foi
-- PAGO), valor_bruto_cents = total_excluding_tax + soma dos descontos (o valor
-- antes de qualquer desconto, sem imposto; não o subtotal da Stripe, que já
-- vem com o desconto de item embutido) e desconto_cents = soma de
-- total_discount_amounts[].amount. O desconto é genuíno quando
-- desconto > 0, bruto >= pago e pago + desconto = bruto. Aí os pisos de compra
-- (compra_valor_abaixo_do_preco) e de renovação (renovacao_valor_abaixo_do_ciclo)
-- comparam o BRUTO, e a fatura zerada (cupom de 100%) deixa de cair em
-- fatura_sem_valor_em_usd; a moeda continua tendo de ser USD.
--
-- Imposto e crédito. O checkout não liga automatic_tax, então hoje não há
-- imposto. Com imposto somado, ou com crédito de saldo do cliente abatido,
-- amount_paid deixa de ser igual a total_excluding_tax, a conta não fecha e a
-- fatura volta à régua antiga (compara o pago, alarme, uma pessoa decide):
-- falha fechada, nunca concede a mais. Campo ausente ou ilegível também volta
-- à régua antiga, então evento sem os campos novos se comporta como antes.
--
-- O que se grava. gross_cents continua sendo o valor PAGO (0 no cupom de
-- 100%); o desconto vai na nota do pagamento (DIRC: sem coluna nova). Efeito
-- conhecido: o último pagamento de uma assinatura comprada com cupom é o valor
-- com desconto, e ele entra no piso da renovação (least com o preço do plano),
-- então a renovação dessa assinatura passa com o valor do cupom.
--
-- Idempotente; sem transação explícita (o runner envolve em transação).

-- ── 1. billing_payments: zero só na linha RECEIVED da Stripe ──
-- O cupom de 100% gera fatura paga de valor zero, e o pagamento dela é o que
-- prova a compra (renovação, período pago vigente, idempotência pela fatura).
-- Só a linha RECEIVED da Stripe pode ter gross_cents = 0; manual, Asaas e
-- estorno seguem exigindo valor positivo. Toda linha existente já satisfaz a
-- regra nova (era > 0), então trocar a constraint não falha em banco nenhum.
alter table public.billing_payments drop constraint if exists billing_payments_gross_cents_positivo;
alter table public.billing_payments drop constraint if exists billing_payments_gross_cents_valido;
alter table public.billing_payments add constraint billing_payments_gross_cents_valido check (
  gross_cents > 0 or (gross_cents = 0 and origem = 'stripe' and status = 'RECEIVED')
);

-- ── 2. fn_billing_stripe_aplicar_evento com o cupom ──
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
  v_bruto bigint;
  v_desconto bigint;
  v_desconto_ok boolean := false;
  v_valor_piso bigint;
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
    -- Cupom da Stripe (migration 1190). valor_cents continua sendo o que foi
    -- PAGO e é o que se grava. valor_bruto_cents é o valor antes dos descontos
    -- e sem imposto (total_excluding_tax + descontos) e desconto_cents a soma de
    -- total_discount_amounts, os dois do objeto da fatura no evento assinado.
    -- O desconto só vale quando fecha a conta: desconto > 0, bruto >= pago e
    -- pago + desconto = bruto (o pago é o total sem imposto, sem crédito de
    -- saldo e sem imposto somado). Qualquer outra coisa (campo ausente,
    -- ilegível, negativo, crédito, imposto) volta à régua antiga: os pisos
    -- comparam o valor pago.
    begin
      v_bruto := nullif(p_dados->>'valor_bruto_cents', '')::bigint;
      v_desconto := nullif(p_dados->>'desconto_cents', '')::bigint;
    exception when others then
      v_bruto := null;
      v_desconto := null;
    end;
    v_desconto_ok := coalesce(
      v_valor >= 0 and v_desconto > 0 and v_bruto >= v_valor and v_valor + v_desconto = v_bruto,
      false
    );
    v_valor_piso := case when v_desconto_ok then v_bruto else v_valor end;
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
    elsif v_valor is null or v_valor < 0 or (v_valor = 0 and not v_desconto_ok)
      or upper(coalesce(p_dados->>'moeda', '')) <> 'USD' then
      -- Fatura em outra moeda nunca concede. Fatura zerada só concede quando o
      -- desconto prova o zero (cupom de 100%: desconto = bruto); o bruto ainda
      -- passa pelos pisos abaixo. Zerada sem desconto que feche a conta (teste,
      -- crédito de saldo) não concede.
      v_resultado := 'ignorado';
      v_alarme := 'fatura_sem_valor_em_usd';
    elsif not v_plano_existe or v_ciclo is null or v_ciclo not in ('monthly', 'semiannual', 'yearly') then
      v_resultado := 'divergente';
      v_alarme := 'plano_ou_ciclo_desconhecido';
    elsif exists (select 1 from public.billing_payments where stripe_invoice_id = v_invoice) then
      v_resultado := 'ja_aplicado';
    elsif v_renovacao and v_valor_piso < coalesce(least(case v_ciclo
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
      -- vazio deixa só o último pagamento (least ignora nulo). Cupom da Stripe
      -- compara o bruto (v_valor_piso, 1190); crédito de saldo ou desconto que
      -- não fecha a conta compara o pago e continua divergente: o alarme avisa
      -- e uma pessoa resolve.
      v_resultado := 'divergente';
      v_alarme := 'renovacao_valor_abaixo_do_ciclo';
    elsif not v_renovacao
      and (coalesce(p_dados->>'motivo_da_fatura', '') = 'subscription_create' or v_valor = 0)
      and v_valor_piso < coalesce(case v_ciclo
        when 'yearly' then v_plano.price_yearly_usd_cents
        when 'semiannual' then v_plano.price_semiannual_usd_cents
        else v_plano.price_monthly_usd_cents
      end, 0) then
      -- Piso da COMPRA, só na primeira fatura (subscription_create): o valor
      -- tem de cobrir o preço em USD do plano do metadata para o ciclo, que é
      -- o mesmo preço com que o checkout criou a assinatura. Com cupom da
      -- Stripe (1190) o que se compara é o bruto, antes do desconto, e a
      -- fatura zerada pelo cupom passa por este piso em qualquer motivo
      -- (zerada nunca concedia; agora só concede com o bruto no preço). Abaixo:
      -- divergente com alarme, nada gravado. Não vale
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
        v_inicio, v_fim, md5('HC:stripe:inv:' || v_invoice)::uuid,
        case when v_desconto_ok
          then 'Stripe: assinatura (cupom: desconto de ' || v_desconto || ' sobre ' || v_bruto || ' centavos de dólar)'
          else 'Stripe: assinatura'
        end,
        null, 'stripe', null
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
  '1130: aplica um evento da Stripe dos planos (empresas dos EUA) no mesmo billing_contracts do Asaas. Recibo em billing_stripe_eventos na mesma transação (repetido = sem efeito; falha = sem recibo, a Stripe reentrega). A organização do metadata só vale com o customer gravado em billing_stripe_clientes. invoice.paid grava billing_payments (USD, único por stripe_invoice_id) e estende o período com greatest(), fim exclusivo 00:00 de São Paulo do dia seguinte; invoice.payment_failed chama fn_billing_conferir_vencimento; subscription.updated sincroniza cancel_at_period_end; subscription.deleted liga cancel_at_period_end e grava stripe_assinatura_encerrada_em. Outra assinatura viva (Asaas ou Stripe) no contrato: divergente, nada muda. livemode do evento diferente do modo da chave: recusado (billing_livemode_divergente) antes do recibo, a Stripe reentrega. invoice.paid e checkout.session.completed de assinatura canceled/incomplete_expired: ignorado (motivo assinatura_encerrada_na_stripe); subscription.updated com esse status grava stripe_assinatura_encerrada_em. Outro plano com período pago vigente (fn_billing_periodo_pago_vigente): divergente, alarme troca_de_plano_com_periodo_vigente, salvo na renovação da assinatura viva do próprio contrato (motivo_da_fatura = subscription_cycle E pagamento Stripe já aplicado da mesma assinatura em billing_payments.stripe_subscription_id; sem as duas provas, inclusive motivo ausente, é compra): ela estende o período e grava o pagamento mantendo o plan_id do contrato (a troca do admin vale), com o alarme plano_do_metadata_diverge_do_contrato quando o metadata diz outro plano. Compra aplicada = pagamento Stripe recebido da mesma assinatura sem linha de estorno (REFUNDED com estorna_pagamento_id). Renovação com valor abaixo do menor entre o preço em USD atual do plano do contrato para o ciclo e o último pagamento aplicado da mesma assinatura: divergente, alarme renovacao_valor_abaixo_do_ciclo, nada gravado (crédito de saldo abaixo dos dois também; o alarme avisa e uma pessoa resolve). Só conta como último pago a fatura de subscription_create ou subscription_cycle (billing_payments.stripe_motivo_da_fatura). Primeira fatura (subscription_create) abaixo do preço em USD do plano do metadata para o ciclo: divergente, alarme compra_valor_abaixo_do_preco. charge.refunded (organização pelo pagamento da fatura, customer conferido): reembolso total grava linha REFUNDED com estorna_pagamento_id (alarme estorno_confirmado) e corta o plano (D-086, fn_billing_stripe_cortar_por_estorno: só quando o pagamento sustenta o período vigente; devolve corte e cancelar_assinatura, a assinatura do contrato que a aplicação cancela na Stripe), parcial só registra o valor no recibo (alarme parcialmente_estornado) e não mexe no contrato. charge.dispute.created: só registra o valor e soa o alarme disputa_aberta. charge.dispute.closed com status lost: estorno total (mesma linha REFUNDED, um por pagamento, e o mesmo corte; alarme disputa_perdida); won: só o recibo e o alarme disputa_ganha; outro status: disputa_encerrada. Falha inesperada do corte não desfaz o estorno (corte estorno_corte_falhou) e, como no Asaas, ainda pede o cancelamento quando a assinatura do pagamento é a do contrato e o pagamento é do período vigente. O pedido guarda o evento que o gravou (stripe_cancelamento_evento_id); a reentrega (repetido) DESSE evento com o pedido ainda pendente devolve cancelar_assinatura de novo, e a de qualquer outro evento não. invoice.paid aplicado limpa o pedido (o cliente pagou de novo). O repetido devolve a organização e o alarme do recibo (billing_stripe_eventos.alarme), para a aplicação refazer o aviso na reentrega. Reembolso ou disputa de customer gravado em billing_stripe_clientes (mesmo modo) cuja fatura ainda não tem pagamento: pagamento_ainda_nao_gravado, SEM recibo (a rota responde erro e a Stripe reentrega), salvo quando o invoice.paid dessa fatura já tem recibo divergente, ignorado ou sem_vinculo da mesma organização ou sem organização (fatura avulsa, customer divergente) (billing_stripe_eventos.stripe_invoice_id): aí é fim, recibo ignorado com motivo fatura_nao_aplicada; customer desconhecido ou sem fatura: sem_vinculo terminal. 1190: cupom da Stripe. invoice.paid pode trazer valor_bruto_cents (total sem imposto + descontos) e desconto_cents (soma de total_discount_amounts); quando desconto > 0, bruto >= pago e pago + desconto = bruto, os pisos de compra e de renovação comparam o bruto, e a fatura zerada (cupom de 100%) concede; senão comparam o valor pago, como antes. O pagamento grava o valor pago (gross_cents, 0 no cupom de 100%) e o desconto na nota.';

revoke execute on function public.fn_billing_stripe_aplicar_evento(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.fn_billing_stripe_aplicar_evento(text, text, text, jsonb) to service_role;
