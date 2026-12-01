-- manifest: `fn_relatorio_financeiro` ganha `p_pipeline` e `p_owner` (nulos por padrão): com filtro, só entram comandas ligadas (crm_lead_links) a negócio do funil/responsável e os lançamentos dessas comandas; lançamento avulso sai do recorte; `fn_lancamentos_do_recorte` entrega a lista de lançamentos no mesmo recorte; sem filtro o resultado é idêntico ao anterior (Faturamento, filtros por funil e atendente).

-- ---- relatório financeiro filtra por funil e responsável (migration 1028) ----
-- A assinatura de 3 argumentos sai: com as duas coexistindo, a chamada de 3
-- argumentos da REST ficaria ambígua. Quem chama com 3 continua funcionando (os
-- dois novos têm default nulo, e sem filtro o resultado é o de sempre).
drop function if exists public.fn_relatorio_financeiro(uuid, date, date);

create or replace function public.fn_relatorio_financeiro(
  p_org uuid,
  p_de date,
  p_ate date,
  p_pipeline uuid default null,
  p_owner uuid default null
)
returns jsonb
language plpgsql
stable
set search_path = public
as $fn$
-- ⚠️ `plpgsql` e NÃO `language sql`, por D7 da ADR-0002: as tabelas da comanda
-- (`sales`, `commissions`, `sale_items`) saíram do baseline e só existem onde o
-- módulo está instalado, e a forma `language sql` é validada na CRIAÇÃO
-- (medido em Postgres 15: `relation does not exist`).
--
-- O relatório tem DUAS fontes — o caixa (`financial_entries`, do núcleo) e a
-- comanda. Onde o módulo não está instalado, o relatório não some: ele devolve o
-- MESMO formato com as seções da comanda vazias e o caixa fechado. Um relatório
-- que volta `null` faria a tela quebrar num banco sem o módulo, e um relatório
-- que fingisse "R$ 0,00 em comandas" seria mentira de negócio.
declare v jsonb;
begin
  if to_regclass('public.sales') is null then
    return jsonb_build_object(
      'de', p_de,
      'ate', p_ate,
      'entradas_cents', coalesce((
        select sum(amount_cents) from public.financial_entries
         where organization_id = p_org and status = 'paid' and direction = 'in'
           and entry_date between p_de and p_ate
           and p_pipeline is null and p_owner is null), 0),
      'saidas_cents', coalesce((
        select sum(amount_cents) from public.financial_entries
         where organization_id = p_org and status = 'paid' and direction = 'out'
           and entry_date between p_de and p_ate
           and p_pipeline is null and p_owner is null), 0),
      'saldo_cents', coalesce((
        select sum(case when direction = 'in' then amount_cents else -amount_cents end)
          from public.financial_entries
         where organization_id = p_org and status = 'paid'
           and entry_date between p_de and p_ate
           and p_pipeline is null and p_owner is null), 0),
      'comandas_finalizadas', 0,
      'comandas_estornadas', 0,
      'faturado_cents', 0,
      'ticket_medio_cents', 0,
      'por_forma', '[]'::jsonb,
      'por_profissional', '[]'::jsonb,
      'por_servico', '[]'::jsonb,
      'por_cliente', '[]'::jsonb,
      'por_moeda', '{}'::jsonb
    );
  end if;

  -- Os parâmetros plpgsql NÃO são visíveis dentro de EXECUTE (SQL dinâmico): sem o
  -- USING, a primeira chamada em banco COM o módulo morria com
  -- `column "p_org" does not exist` na linha 43 do corpo (medido no #1907, no teste
  -- relatorio-financeiro-por-moeda). O USING resolve os três por posição e mantém o
  -- D7: nada é validado na criação, e a query da comanda só existe para quem tem a
  -- comanda — instalação sem módulo nem chega aqui (o `if to_regclass` de cima volta).
  execute $q$
  with vendas_do_recorte as (
    -- Só existe com filtro de funil/responsável. A comanda entra quando algum
    -- negócio (crm_leads) do recorte está ligado a ela por crm_lead_links:
    -- 'order' (target = a comanda, o vínculo que o ganho grava) ou 'appointment'
    -- (target = o agendamento da comanda). EXISTS, e não join, para uma comanda
    -- ligada a dois negócios do recorte contar uma vez só.
    select s.id
      from public.sales s
     where ($4::uuid is not null or $5::uuid is not null)
       and s.organization_id = $1
       and exists (
         select 1
           from public.crm_lead_links k
           join public.crm_leads l
             on l.id = k.lead_id and l.organization_id = $1
          where k.organization_id = $1
            and ((k.target_kind = 'order' and k.target_id = s.id)
              or (k.target_kind = 'appointment'
                  and s.appointment_id is not null
                  and k.target_id = s.appointment_id))
            and ($4::uuid is null or l.pipeline_id = $4)
            and ($5::uuid is null or l.owner_user_id = $5)
       )
  ),
  lancamentos as (
    -- Com filtro, lançamento sem comanda (sale_id nulo) fica FORA do recorte:
    -- ele não pertence a funil nem a responsável nenhum.
    select direction, amount_cents, currency
      from public.financial_entries
     where organization_id = $1
       and status = 'paid'
       and entry_date between $2 and $3
       and ($4::uuid is null and $5::uuid is null
            or sale_id in (select id from vendas_do_recorte))
  ),
  comandas as (
    select id, status, total_cents, currency, reversed_at, payment_method_id, contact_id
      from public.sales
     where organization_id = $1
       and finalized_at is not null
       and finalized_at::date between $2 and $3
       and ($4::uuid is null and $5::uuid is null
            or id in (select id from vendas_do_recorte))
  ),
  por_forma as (
    select coalesce(pm.name, 'Sem forma') as nome,
           count(*)                       as quantidade,
           sum(c.total_cents)             as total_cents
      from comandas c
      left join public.payment_methods pm
        on pm.id = c.payment_method_id and pm.organization_id = $1
     group by 1
  ),
  por_profissional as (
    select co.attendant_user_id,
           count(*)              as itens,
           sum(co.amount_cents)  as comissao_cents
      from public.commissions co
      join public.sale_items si
        on si.id = co.sale_item_id and si.organization_id = $1
      join comandas s on s.id = si.sale_id
     where co.organization_id = $1
       and co.status <> 'reversed'
     group by 1
  ),
  por_servico as (
    -- Agrupa pela DESCRIÇÃO congelada no item, e não pelo nome atual do tipo de
    -- evento. É o que o cliente comprou, com o nome que tinha na hora — e é o
    -- único agrupamento que continua verdadeiro depois de alguém renomear um
    -- serviço. O item avulso (sem `event_type_id`) entra por aqui também, em vez
    -- de sumir do relatório.
    select si.description       as nome,
           sum(si.quantity)     as quantidade,
           sum(si.total_cents)  as total_cents
      from public.sale_items si
      join comandas s on s.id = si.sale_id
     where si.organization_id = $1
     group by 1
  ),
  por_cliente as (
    select c.contact_id,
           count(*)             as comandas,
           sum(c.total_cents)   as total_cents
      from comandas c
     where c.contact_id is not null
     group by 1
  ),
  -- Daqui para baixo, os mesmos agrupamentos com a moeda na chave. Ficam
  -- paralelos aos de cima, em vez de o topo passar a somar os blocos, para que
  -- se prove por leitura que nenhum campo antigo mudou de conta.
  moedas as (
    select currency as moeda from lancamentos
    union
    select currency from comandas
  ),
  forma_por_moeda as (
    select c.currency                     as moeda,
           coalesce(pm.name, 'Sem forma') as nome,
           count(*)                       as quantidade,
           sum(c.total_cents)             as total_cents
      from comandas c
      left join public.payment_methods pm
        on pm.id = c.payment_method_id and pm.organization_id = $1
     group by 1, 2
  ),
  profissional_por_moeda as (
    select s.currency            as moeda,
           co.attendant_user_id,
           count(*)              as itens,
           sum(co.amount_cents)  as comissao_cents
      from public.commissions co
      join public.sale_items si
        on si.id = co.sale_item_id and si.organization_id = $1
      join comandas s on s.id = si.sale_id
     where co.organization_id = $1
       and co.status <> 'reversed'
     group by 1, 2
  ),
  servico_por_moeda as (
    select s.currency           as moeda,
           si.description       as nome,
           sum(si.quantity)     as quantidade,
           sum(si.total_cents)  as total_cents
      from public.sale_items si
      join comandas s on s.id = si.sale_id
     where si.organization_id = $1
     group by 1, 2
  ),
  cliente_por_moeda as (
    select c.currency           as moeda,
           c.contact_id,
           count(*)             as comandas,
           sum(c.total_cents)   as total_cents
      from comandas c
     where c.contact_id is not null
     group by 1, 2
  )
  select jsonb_build_object(
    'de', $2,
    'ate', $3,
    'entradas_cents', coalesce((select sum(amount_cents) from lancamentos where direction = 'in'), 0),
    'saidas_cents',   coalesce((select sum(amount_cents) from lancamentos where direction = 'out'), 0),
    'saldo_cents',    coalesce((select sum(case when direction = 'in' then amount_cents else -amount_cents end) from lancamentos), 0),
    'comandas_finalizadas', (select count(*) from comandas),
    'comandas_estornadas',  (select count(*) from comandas where reversed_at is not null),
    'faturado_cents',       coalesce((select sum(total_cents) from comandas), 0),
    'ticket_medio_cents',   coalesce((select sum(total_cents) / nullif(count(*), 0) from comandas), 0),
    'por_forma', coalesce((
      select jsonb_agg(jsonb_build_object('nome', nome, 'quantidade', quantidade, 'total_cents', total_cents)
             order by total_cents desc)
        from por_forma
    ), '[]'::jsonb),
    'por_profissional', coalesce((
      select jsonb_agg(jsonb_build_object('attendant_user_id', attendant_user_id, 'itens', itens, 'comissao_cents', comissao_cents)
             order by comissao_cents desc)
        from por_profissional
    ), '[]'::jsonb),
    'por_servico', coalesce((
      select jsonb_agg(jsonb_build_object('nome', nome, 'quantidade', quantidade, 'total_cents', total_cents)
             order by total_cents desc)
        from (select * from por_servico order by total_cents desc limit 10) t
    ), '[]'::jsonb),
    'por_cliente', coalesce((
      select jsonb_agg(jsonb_build_object('contact_id', contact_id, 'comandas', comandas, 'total_cents', total_cents)
             order by total_cents desc)
        from (select * from por_cliente order by total_cents desc limit 10) t
    ), '[]'::jsonb),
    -- O corte de 10 vale POR MOEDA: a lista do real e a do euro são listas
    -- diferentes, e cortar a soma misturada deixaria a moeda menor sem linha.
    'por_moeda', coalesce((
      select jsonb_object_agg(m.moeda, jsonb_build_object(
        'entradas_cents', coalesce((select sum(l.amount_cents) from lancamentos l where l.currency = m.moeda and l.direction = 'in'), 0),
        'saidas_cents',   coalesce((select sum(l.amount_cents) from lancamentos l where l.currency = m.moeda and l.direction = 'out'), 0),
        'saldo_cents',    coalesce((select sum(case when l.direction = 'in' then l.amount_cents else -l.amount_cents end) from lancamentos l where l.currency = m.moeda), 0),
        'comandas_finalizadas', (select count(*) from comandas c where c.currency = m.moeda),
        'comandas_estornadas',  (select count(*) from comandas c where c.currency = m.moeda and c.reversed_at is not null),
        'faturado_cents',       coalesce((select sum(c.total_cents) from comandas c where c.currency = m.moeda), 0),
        'ticket_medio_cents',   coalesce((select sum(c.total_cents) / nullif(count(*), 0) from comandas c where c.currency = m.moeda), 0),
        'por_forma', coalesce((
          select jsonb_agg(jsonb_build_object('nome', f.nome, 'quantidade', f.quantidade, 'total_cents', f.total_cents)
                 order by f.total_cents desc)
            from forma_por_moeda f
           where f.moeda = m.moeda
        ), '[]'::jsonb),
        'por_profissional', coalesce((
          select jsonb_agg(jsonb_build_object('attendant_user_id', p.attendant_user_id, 'itens', p.itens, 'comissao_cents', p.comissao_cents)
                 order by p.comissao_cents desc)
            from profissional_por_moeda p
           where p.moeda = m.moeda
        ), '[]'::jsonb),
        'por_servico', coalesce((
          select jsonb_agg(jsonb_build_object('nome', t.nome, 'quantidade', t.quantidade, 'total_cents', t.total_cents)
                 order by t.total_cents desc)
            from (select * from servico_por_moeda sv where sv.moeda = m.moeda order by sv.total_cents desc limit 10) t
        ), '[]'::jsonb),
        'por_cliente', coalesce((
          select jsonb_agg(jsonb_build_object('contact_id', t.contact_id, 'comandas', t.comandas, 'total_cents', t.total_cents)
                 order by t.total_cents desc)
            from (select * from cliente_por_moeda cl where cl.moeda = m.moeda order by cl.total_cents desc limit 10) t
        ), '[]'::jsonb)
      ))
        from moedas m
    ), '{}'::jsonb)
  );
  $q$ into v using p_org, p_de, p_ate, p_pipeline, p_owner;
  return v;
end $fn$;

revoke execute on function public.fn_relatorio_financeiro(uuid, date, date, uuid, uuid) from public, anon;
grant  execute on function public.fn_relatorio_financeiro(uuid, date, date, uuid, uuid) to authenticated, service_role;

-- Lançamentos do caixa recortados por funil/responsável do negócio: o MESMO
-- vínculo do relatório (crm_lead_links 'order' -> comanda, ou 'appointment' ->
-- agendamento da comanda), para a lista da tela bater com os cartões. Lançamento
-- sem comanda (sale_id nulo) não pertence a funil nem responsável: sai.
-- plpgsql + to_regclass pelo mesmo motivo do relatório (ADR-0002 D7): `sales` só
-- existe onde o módulo está instalado. Invoker: a RLS segue decidindo.
create or replace function public.fn_lancamentos_do_recorte(
  p_org uuid,
  p_de date,
  p_ate date,
  p_status text,
  p_pipeline uuid default null,
  p_owner uuid default null,
  p_limite int default 500
)
returns table (
  id uuid,
  account_id uuid,
  account_plan_id uuid,
  sale_id uuid,
  direction text,
  amount_cents bigint,
  currency text,
  description text,
  entry_date date,
  status text,
  paid_at timestamptz,
  origin text,
  reverses_entry_id uuid,
  created_at timestamptz
)
language plpgsql
stable
set search_path = public
as $fn$
begin
  if to_regclass('public.sales') is null then
    return;
  end if;
  return query execute $q$
    select fe.id, fe.account_id, fe.account_plan_id, fe.sale_id, fe.direction,
           fe.amount_cents, fe.currency, fe.description, fe.entry_date, fe.status,
           fe.paid_at, fe.origin, fe.reverses_entry_id, fe.created_at
      from public.financial_entries fe
     where fe.organization_id = $1
       and ($2::date is null or fe.entry_date >= $2)
       and ($3::date is null or fe.entry_date <= $3)
       and ($4::text is null or fe.status = $4)
       and fe.sale_id in (
         select s.id
           from public.sales s
          where s.organization_id = $1
            and exists (
              select 1
                from public.crm_lead_links k
                join public.crm_leads l
                  on l.id = k.lead_id and l.organization_id = $1
               where k.organization_id = $1
                 and ((k.target_kind = 'order' and k.target_id = s.id)
                   or (k.target_kind = 'appointment'
                       and s.appointment_id is not null
                       and k.target_id = s.appointment_id))
                 and ($5::uuid is null or l.pipeline_id = $5)
                 and ($6::uuid is null or l.owner_user_id = $6)
            )
       )
     order by fe.entry_date desc
     limit $7
  $q$ using p_org, p_de, p_ate, p_status, p_pipeline, p_owner, p_limite;
end $fn$;

revoke execute on function public.fn_lancamentos_do_recorte(uuid, date, date, text, uuid, uuid, int) from public, anon;
grant  execute on function public.fn_lancamentos_do_recorte(uuid, date, date, text, uuid, uuid, int) to authenticated, service_role;
