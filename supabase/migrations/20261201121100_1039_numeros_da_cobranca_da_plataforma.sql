-- manifest: **Números do topo de /admin/cobranca (leva 2, E32).** `fn_cobranca_numeros_da_plataforma(p_inicio, p_fim)`: receita do mês (pagamentos confirmados menos estornos), inadimplência (contratos atrasados, qtd e valor) e cancelamentos no mês, da assinatura Hiperbold (`billing_*`). Só service_role. Espelho no apêndice do baseline.

create or replace function public.fn_cobranca_numeros_da_plataforma(p_inicio timestamptz, p_fim timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  with recebido as (
    select
      coalesce(sum(gross_cents) filter (where status in ('RECEIVED_IN_CASH', 'CONFIRMED', 'RECEIVED')), 0)::bigint as recebido_cents,
      coalesce(sum(gross_cents) filter (where status = 'REFUNDED'), 0)::bigint as estornado_cents
    from public.billing_payments
    where paid_at >= p_inicio and paid_at < p_fim
  ),
  atrasados as (
    select
      count(*)::bigint as qtd,
      coalesce(sum(
        case c.cycle
          when 'yearly' then coalesce(p.price_yearly_cents, p.price_monthly_cents)
          when 'semiannual' then coalesce(p.price_semiannual_cents, p.price_monthly_cents)
          else p.price_monthly_cents
        end
      ), 0)::bigint as cents
    from public.billing_contracts c
    join public.billing_plans p on p.id = c.plan_id
    where c.status = 'atrasada'
  ),
  cancelados as (
    select count(distinct contract_id)::bigint as qtd
    from public.billing_contract_eventos
    where tipo in ('estado', 'conferidor')
      and para = 'cancelada'
      and criado_em >= p_inicio and criado_em < p_fim
  )
  select jsonb_build_object(
    'moeda', 'BRL',
    'recebido_cents', r.recebido_cents,
    'estornado_cents', r.estornado_cents,
    'receita_cents', r.recebido_cents - r.estornado_cents,
    'inadimplencia_qtd', a.qtd,
    'inadimplencia_cents', a.cents,
    'cancelamentos_qtd', x.qtd
  )
  from recebido r, atrasados a, cancelados x;
$fn$;

comment on function public.fn_cobranca_numeros_da_plataforma(timestamptz, timestamptz) is
  'Os três números do topo de /admin/cobranca (assinatura Hiperbold, módulo billing_*, sempre BRL). Receita = pagamentos RECEIVED_IN_CASH/CONFIRMED/RECEIVED com paid_at em [p_inicio, p_fim) MENOS as linhas REFUNDED (estorno é linha nova, billing_payments é só de acréscimo) com paid_at no mesmo intervalo; CHARGEBACK_REQUESTED não conta. Inadimplência = contratos billing_contracts.status=atrasada AGORA (qtd e soma do preço do plano contratado no ciclo do contrato: yearly/semiannual, senão mensal; sem preço do ciclo cai no mensal). Cancelamentos = contratos distintos com evento de transição para cancelada em billing_contract_eventos.criado_em no intervalo (fonte datada de toda saída, manual ou do conferidor; billing_cancel_feedback só existe quando o cliente responde a pesquisa). SECURITY DEFINER sem seletor de organização: agrega a instalação inteira, só service_role (a página do admin checa platform admin antes).';

revoke execute on function public.fn_cobranca_numeros_da_plataforma(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_cobranca_numeros_da_plataforma(timestamptz, timestamptz) to service_role;
