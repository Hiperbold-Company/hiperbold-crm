-- manifest: a exclusão automática dos dados respeita o prazo extra: com billing_contracts.bloqueio_a_partir_de no futuro a empresa não é candidata, não é avisada nem excluída; vencido, os 90 dias contam do maior entre o fim da assinatura e o fim do prazo, com avisos de novo
--
-- Antes, fn_exclusao_candidatas contava 90 dias da suspensão ou do cancelamento e ignorava o prazo dado por
-- fn_billing_estender_carencia: a empresa podia ser avisada e excluída ainda com o acesso liberado.
--
-- - Prazo no futuro: fora da lista; a guarda da execução recusa (exclusao_em_prazo_extra), também a manual agendada.
--   "Excluir agora" do admin da plataforma (p_forcar) segue passando.
-- - Prazo dado com exclusão já agendada ou começada: a automática sai na hora e volta com data e avisos novos.
-- - Sem prazo (nulo) ou com prazo anterior ao fim da assinatura: igual a antes.
--
-- Só recria quatro funções, com a mesma assinatura e as mesmas permissões. Não altera dado nenhum.
-- fn_exclusao_executar NÃO é recriada de propósito: recriá-la apagaria o statement_timeout posto pela 1270.

-- ── 1. fn_exclusao_sincronizar ──
create or replace function public.fn_exclusao_sincronizar(p_dias integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_novas integer := 0;
  v_atualizadas integer := 0;
  v_apagadas integer := 0;
  v_interrompidas integer := 0;
begin
  -- O piso mora no corpo: a Política de Privacidade promete 90 dias, e nenhum chamador (nem um psql na mão)
  -- encurta isso pelo parâmetro.
  if p_dias is null or p_dias < 90 or p_dias > 365 then
    raise exception 'exclusao_dias_invalido' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('org_exclusoes_sincronizar', 0));

  -- 1325: exclusão que tinha COMEÇADO (executando) antes de um prazo extra não continua: a linha sai e, vencido o
  -- prazo, a programação nasce de novo com data e avisos novos.
  with interrompidas as (
    delete from public.org_exclusoes_programadas x
     using public.billing_contracts bc
     where bc.organization_id = x.organization_id
       and x.origem = 'automatica'
       and x.estado = 'executando'
       and bc.status in ('cancelada', 'suspensa')
       and bc.bloqueio_a_partir_de > x.fim_da_assinatura_em
    returning 1
  )
  select count(*) into v_interrompidas from interrompidas;

  with novas as (
    insert into public.org_exclusoes_programadas
      (organization_id, origem, motivo, fim_da_assinatura_em, excluir_em)
    select c.organization_id, 'automatica', c.motivo, c.fim_em,
           greatest(c.fim_em + make_interval(days => p_dias), now() + interval '30 days')
      from public.fn_exclusao_candidatas() c
     where not exists (
       select 1 from public.org_exclusoes_programadas x where x.organization_id = c.organization_id
     )
    on conflict (organization_id) do nothing
    returning 1
  )
  select count(*) into v_novas from novas;

  -- A data mudou (suspensa que virou cancelada, N alterado, contrato reaberto e acabado de novo): os avisos
  -- anteriores eram de outra data, então os marcadores voltam a nulo e a fila de e-mail, que é por data,
  -- avisa de novo. NUNCA se antecipa uma data para dentro dos próximos 30 dias: diminuir N (ou o contrato
  -- reaberto e acabado antes) não pode trazer a exclusão para hoje sem aviso. A data nova só vale se for mais
  -- tarde que a de hoje, ou se ainda deixar 30 dias; senão a data atual fica como está.
  with alvo as (
    select x.organization_id, c.motivo, c.fim_em,
           case
             when greatest(c.fim_em + make_interval(days => p_dias), x.created_at + interval '30 days') >= x.excluir_em
               then greatest(c.fim_em + make_interval(days => p_dias), x.created_at + interval '30 days')
             when greatest(c.fim_em + make_interval(days => p_dias), x.created_at + interval '30 days') >= now() + interval '30 days'
               then greatest(c.fim_em + make_interval(days => p_dias), x.created_at + interval '30 days')
             else x.excluir_em
           end as nova_data
      from public.org_exclusoes_programadas x
      join public.fn_exclusao_candidatas() c on c.organization_id = x.organization_id
     where x.origem = 'automatica'
       and x.estado = 'programada'
  ), mudou as (
    update public.org_exclusoes_programadas x
       set motivo = a.motivo,
           fim_da_assinatura_em = a.fim_em,
           excluir_em = a.nova_data,
           aviso_30_dias_em = case when x.excluir_em is distinct from a.nova_data then null else x.aviso_30_dias_em end,
           aviso_7_dias_em = case when x.excluir_em is distinct from a.nova_data then null else x.aviso_7_dias_em end
      from alvo a
     where x.organization_id = a.organization_id
       and (x.motivo is distinct from a.motivo
            or x.fim_da_assinatura_em is distinct from a.fim_em
            or x.excluir_em is distinct from a.nova_data)
    returning 1
  )
  select count(*) into v_atualizadas from mudou;

  -- Reativou ou pagou de novo (o contrato saiu de cancelada/suspensa) ou virou conta manual: a programação
  -- AUTOMÁTICA some, inclusive a que o admin tinha cancelado à mão (a próxima vez que acabar é outro ciclo).
  -- 0964: a que está EXECUTANDO fica (a exclusão já começou; o trigger do contrato barra a reativação, mas a linha é o
  -- registro de que Storage e conexões estão sendo apagados e de que a rodada seguinte retoma).
  with apagadas as (
    delete from public.org_exclusoes_programadas x
     where x.origem = 'automatica'
       and x.estado <> 'executando'
       and not exists (select 1 from public.fn_exclusao_candidatas() c where c.organization_id = x.organization_id)
       -- 1325: a que o admin cancelou à mão continua cancelada durante o prazo extra. Se saísse, a exclusão
       -- voltaria programada quando o prazo vencesse.
       and not (
         x.estado = 'cancelada'
         and exists (
           select 1 from public.billing_contracts bc
            where bc.organization_id = x.organization_id
              and bc.status in ('cancelada', 'suspensa')
              and bc.bloqueio_a_partir_de > now()
         )
       )
    returning 1
  )
  select count(*) into v_apagadas from apagadas;

  return jsonb_build_object('programadas', v_novas, 'atualizadas', v_atualizadas, 'canceladas_por_reativacao', v_apagadas + v_interrompidas);
end;
$$;

comment on function public.fn_exclusao_sincronizar(integer) is
  '0959: cria, atualiza e apaga as programações AUTOMÁTICAS de exclusão conforme os contratos de hoje (fn_exclusao_candidatas). p_dias é a guarda após o fim da assinatura (90 a 365; piso e teto moram aqui, os mesmos da configuração). Não toca em programação manual nem na que está executando (0964). 1325: prazo extra no futuro tira a programação (menos a que o admin cancelou à mão) e interrompe a que estava executando. Devolve as contagens programadas, atualizadas e canceladas_por_reativacao (inclui as que saíram por prazo extra).';

revoke execute on function public.fn_exclusao_sincronizar(integer) from public, anon, authenticated;
grant execute on function public.fn_exclusao_sincronizar(integer) to service_role;

-- ── 2. fn_exclusao_pode_executar (a guarda; iniciar e executar perguntam a ela com o contrato travado) ──
create or replace function public.fn_exclusao_pode_executar(p_org uuid, p_forcar boolean default false)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_prog public.org_exclusoes_programadas;
begin
  if p_org is null then
    return 'exclusao_dados_invalidos';
  end if;

  if coalesce(p_forcar, false) then
    if not exists (select 1 from public.organizations where id = p_org) then
      return 'exclusao_org_inexistente';
    end if;
    return 'ok';
  end if;

  select * into v_prog from public.org_exclusoes_programadas where organization_id = p_org;
  if not found then
    return 'exclusao_nao_programada';
  end if;
  if v_prog.estado not in ('programada', 'executando') then
    return 'exclusao_cancelada';
  end if;
  -- 1325: com prazo extra correndo a empresa ainda tem acesso: nada agendado se executa, nem a programação manual.
  if exists (
    select 1 from public.billing_contracts bc
     where bc.organization_id = p_org
       and bc.status in ('cancelada', 'suspensa')
       and bc.bloqueio_a_partir_de > now()
  ) then
    return 'exclusao_em_prazo_extra';
  end if;
  if v_prog.excluir_em > now() then
    return 'exclusao_ainda_nao_venceu';
  end if;
  if v_prog.origem = 'automatica' then
    -- A automática ainda tem de ser verdadeira hoje (reativou ontem à noite = não apaga) e só vale com o aviso
    -- de 7 dias já enfileirado: sem ele o cliente não foi avisado, e a exclusão espera.
    if not exists (select 1 from public.fn_exclusao_candidatas() c where c.organization_id = p_org) then
      return 'exclusao_org_reativada';
    end if;
    -- 1325: o prazo extra veio depois desta programação e a sincronização ainda não refez a data: a data gravada
    -- é a antiga e os avisos também. Espera a sincronização.
    if exists (
      select 1 from public.billing_contracts bc
       where bc.organization_id = p_org
         and bc.bloqueio_a_partir_de > v_prog.fim_da_assinatura_em
    ) then
      return 'exclusao_ainda_nao_venceu';
    end if;
    if v_prog.aviso_7_dias_em is null then
      return 'exclusao_sem_aviso_de_7_dias';
    end if;
  end if;
  if not exists (select 1 from public.organizations where id = p_org) then
    return 'exclusao_org_inexistente';
  end if;
  return 'ok';
end;
$$;

comment on function public.fn_exclusao_pode_executar(uuid, boolean) is
  '0959: a guarda da exclusão, só de leitura. Devolve ok ou o código da recusa: exclusao_nao_programada, exclusao_cancelada, exclusao_em_prazo_extra (1325: contrato cancelada ou suspensa com bloqueio_a_partir_de no futuro, inclusive na programação manual), exclusao_ainda_nao_venceu (ou a data ainda não foi refeita depois de um prazo extra), exclusao_org_reativada (a automática não é mais elegível), exclusao_sem_aviso_de_7_dias (a automática sem o aviso de 7 dias enfileirado), exclusao_org_inexistente. p_forcar (exclusão pedida à mão pelo admin da plataforma) só exige que a organização exista.';

revoke execute on function public.fn_exclusao_pode_executar(uuid, boolean) from public, anon, authenticated;
grant execute on function public.fn_exclusao_pode_executar(uuid, boolean) to service_role;

-- ── 3. fn_billing_estender_carencia (dar prazo tira a exclusão agendada na hora) ──
create or replace function public.fn_billing_estender_carencia(p_org uuid, p_ate timestamptz, p_actor uuid)
returns timestamptz
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_contract record;
begin
  if p_ate is null then
    raise exception 'billing_carencia_data_obrigatoria' using errcode = '22023';
  end if;

  select * into v_contract
    from public.billing_contracts
    where organization_id = p_org
    for update;

  if not found then
    raise exception 'billing_carencia_organizacao_sem_contrato' using errcode = 'P0002';
  end if;

  if v_contract.bloqueio_a_partir_de is null then
    raise exception 'billing_carencia_sem_bloqueio_programado' using errcode = 'P0002';
  end if;

  if p_ate <= v_contract.bloqueio_a_partir_de then
    raise exception 'billing_carencia_data_nao_posterior' using errcode = '22023';
  end if;

  update public.billing_contracts
    set bloqueio_a_partir_de = p_ate
    where id = v_contract.id;

  insert into public.billing_contract_eventos (organization_id, contract_id, tipo, de, para, motivo, actor)
  values (
    p_org, v_contract.id, 'carencia',
    v_contract.bloqueio_a_partir_de::text, p_ate::text,
    'carencia_extra', p_actor
  );

  -- 1325: quem ganha prazo tem acesso de novo, então a exclusão já agendada (ou começada) não vale mais. A automática
  -- sai na hora (a tela e a faixa param de mostrar a data velha) e volta pela sincronização, com 90 dias e avisos
  -- novos, quando o prazo vencer. A que o admin cancelou à mão fica. A manual é escolha do admin: não some, só vai
  -- para 31 dias depois do prazo (o aviso de 30 dias cai já fora dele), com os avisos zerados.
  if p_ate > now() and v_contract.status in ('cancelada', 'suspensa') then
    delete from public.org_exclusoes_programadas
     where organization_id = p_org and origem = 'automatica' and estado in ('programada', 'executando');
    update public.org_exclusoes_programadas
       set estado = 'programada',
           executando_desde = null,
           excluir_em = p_ate + interval '31 days',
           aviso_30_dias_em = null,
           aviso_7_dias_em = null
     where organization_id = p_org
       and origem = 'manual'
       and estado in ('programada', 'executando')
       and excluir_em < p_ate + interval '31 days';
  end if;

  return v_contract.bloqueio_a_partir_de;
end;
$$;

comment on function public.fn_billing_estender_carencia(uuid, timestamptz, uuid) is
  '0910, fase F7, lote 1b, D-069: adia billing_contracts.bloqueio_a_partir_de de UMA organização para p_ate, trocando a escrita direta que app/actions/admin/planoDaOrganizacao.ts (darCarenciaExtra) fazia com o cliente de serviço. Lê e escreve na MESMA transação sob select ... for update: sem janela entre leitura e escrita. Recusa (P0002) organização sem contrato ou sem bloqueio_a_partir_de programado; recusa (22023) data que não é posterior à carência atual (só ADIA). Grava um evento em billing_contract_eventos (tipo=carencia, motivo=carencia_extra, actor=p_actor) na MESMA transação. Devolve o bloqueio_a_partir_de ANTERIOR ao update. 1325: com o contrato em cancelada ou suspensa e data futura, tira a exclusão automática agendada e empurra a manual para 31 dias depois do prazo.';

revoke execute on function public.fn_billing_estender_carencia(uuid, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.fn_billing_estender_carencia(uuid, timestamptz, uuid) to service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'agent_worker') then
    execute 'revoke execute on function public.fn_billing_estender_carencia(uuid, timestamptz, uuid) from agent_worker';
  end if;
end
$$;

-- ── 4. fn_exclusao_candidatas (a regra) ──
create or replace function public.fn_exclusao_candidatas()
returns table (organization_id uuid, motivo text, fim_em timestamptz)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- 1325: prazo extra (bloqueio_a_partir_de) no futuro = a empresa ainda tem acesso, não é candidata. Vencido, a
  -- contagem parte do MAIOR entre o fim da assinatura e o fim do prazo. greatest() ignora nulo: sem prazo, nada muda.
  select bc.organization_id,
         bc.status as motivo,
         greatest(
           coalesce(
             (select max(e.criado_em)
                from public.billing_contract_eventos e
               where e.contract_id = bc.id
                 and e.tipo in ('estado', 'conferidor')
                 and e.para = bc.status),
             bc.updated_at
           ),
           bc.bloqueio_a_partir_de
         ) as fim_em
    from public.billing_contracts bc
    join public.billing_plans p on p.id = bc.plan_id
   where bc.status in ('cancelada', 'suspensa')
     and bc.cycle is not null
     and p.code <> 'ilimitado'
     and (bc.bloqueio_a_partir_de is null or bc.bloqueio_a_partir_de <= now())
     and (
       -- Só compra em PRODUÇÃO conta: o sandbox do Asaas não é cliente. Pagamento do Asaas sem pedido
       -- (ambiente desconhecido) também não conta: na dúvida, não se programa sozinho.
       exists (
         select 1 from public.billing_payments pg
           join public.billing_orders po on po.id = pg.order_id
          where pg.organization_id = bc.organization_id and pg.origem = 'asaas' and po.ambiente = 'producao'
       )
       or exists (
         select 1 from public.billing_orders o
          where o.organization_id = bc.organization_id and o.tipo = 'assinatura' and o.pago_em is not null
            and o.ambiente = 'producao'
       )
     );
$$;

comment on function public.fn_exclusao_candidatas() is
  '0959: as organizações que a regra AUTOMÁTICA de exclusão alcança hoje: contrato cancelada ou suspensa, com ciclo, plano diferente de ilimitado e compra no Asaas em produção (pagamento origem asaas ligado a pedido de produção, ou pedido de assinatura pago em produção). fim_em é quando o contrato entrou nesse estado. Fonte única de fn_exclusao_sincronizar e da guarda de fn_exclusao_executar. 1325: quem tem prazo extra no futuro (billing_contracts.bloqueio_a_partir_de) fica de fora, e fim_em é o maior entre o fim da assinatura e o fim do prazo.';

revoke execute on function public.fn_exclusao_candidatas() from public, anon, authenticated;
grant execute on function public.fn_exclusao_candidatas() to service_role;

comment on column public.org_exclusoes_programadas.fim_da_assinatura_em is
  '0959: o instante em que o contrato entrou em cancelada/suspensa (último evento de estado em billing_contract_eventos; sem evento, updated_at do contrato). Nulo na programação manual. 1325: quando houve prazo extra depois disso, é o fim do prazo.';

notify pgrst, 'reload schema';
