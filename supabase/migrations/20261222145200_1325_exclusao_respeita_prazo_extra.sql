-- manifest: a exclusão dos dados respeita o prazo extra e o pagamento: com billing_contracts.bloqueio_a_partir_de no futuro a empresa não é candidata, avisada nem excluída, e vencido o prazo a contagem recomeça com avisos novos; a exclusão manual programada sai quando a assinatura volta
--
-- Antes, fn_exclusao_candidatas contava 90 dias da suspensão ou do cancelamento e ignorava o prazo dado por
-- fn_billing_estender_carencia: a empresa podia ser avisada e excluída ainda com o acesso liberado. E a exclusão
-- programada à mão com a assinatura terminada sobrevivia ao pagamento: apagava quem tinha voltado a pagar.
--
-- - Prazo no futuro: fora da lista; a guarda da execução recusa (exclusao_em_prazo_extra), também a manual.
--   "Excluir agora" do admin da plataforma (p_forcar) segue passando.
-- - Prazo dado com exclusão agendada: a automática sai na hora e volta com data e avisos novos; a manual vai para
--   prazo + 31 dias. Com a exclusão já começada, dar prazo é recusado.
-- - Assinatura que sai de cancelada/suspensa: a manual programada sai na mesma transação. A programada com a assinatura
--   valendo pede confirmação própria (p_confirmar_assinatura_valendo) e fica, até a empresa cancelar e voltar a pagar.
-- - Sem prazo (nulo) ou com prazo anterior ao fim da assinatura: igual a antes.
--
-- Recria seis funções com as mesmas permissões e cria duas. fn_exclusao_programar ganha um parâmetro com padrão: o
-- código que está no ar continua chamando com três, e só recebe a recusa quando a assinatura está valendo.
-- Não altera dado nenhum ao ser aplicada.
-- Segura também em psql sem transação: a troca da assinatura é um comando só, e o gatilho vem por último, com trava de
-- 3 s que vale dentro e fora de transação (set e reset, não set local). Se ela não vier, só o aviso falta: rode de novo.
-- fn_exclusao_executar NÃO é recriada de propósito: recriá-la apagaria o statement_timeout posto pela 1270.

-- ── 1. A data da exclusão manual, num lugar só ──
create or replace function public.fn_exclusao_data_da_manual(p_org uuid, p_quando timestamptz)
returns timestamptz
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- 31 dias, e não 30: o aviso de 30 dias cai no dia seguinte ao fim do prazo, nunca dentro dele.
  select greatest(
    p_quando,
    (select bc.bloqueio_a_partir_de + interval '31 days'
       from public.billing_contracts bc
      where bc.organization_id = p_org
        and bc.status in ('atrasada', 'suspensa', 'cancelada')
        and bc.bloqueio_a_partir_de > now())
  );
$$;

comment on function public.fn_exclusao_data_da_manual(uuid, timestamptz) is
  '1325: a data efetiva de uma exclusão MANUAL. Com o contrato em atrasada, suspensa ou cancelada e prazo extra no futuro (billing_contracts.bloqueio_a_partir_de), nunca antes de prazo + 31 dias; senão, a data pedida. Lugar único da regra: usam-na fn_exclusao_programar, fn_exclusao_sincronizar e fn_billing_estender_carencia.';

revoke execute on function public.fn_exclusao_data_da_manual(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_exclusao_data_da_manual(uuid, timestamptz) to service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'agent_worker') then
    execute 'revoke execute on function public.fn_exclusao_data_da_manual(uuid, timestamptz) from agent_worker';
  end if;
end
$$;

-- ── 2. fn_exclusao_sincronizar ──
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
  v_por_prazo integer := 0;
  v_manuais integer := 0;
begin
  -- O piso mora no corpo: a Política de Privacidade promete 90 dias, e nenhum chamador (nem um psql na mão)
  -- encurta isso pelo parâmetro.
  if p_dias is null or p_dias < 90 or p_dias > 365 then
    raise exception 'exclusao_dias_invalido' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('org_exclusoes_sincronizar', 0));

  -- 1325: a manual com data dentro do prazo extra (ou logo depois) vai para prazo + 31 dias, antes dos avisos.
  with ajustadas as (
    update public.org_exclusoes_programadas x
       set excluir_em = n.nova, aviso_30_dias_em = null, aviso_7_dias_em = null
      from (
        select y.organization_id, y.excluir_em as antiga,
               public.fn_exclusao_data_da_manual(y.organization_id, y.excluir_em) as nova
          from public.org_exclusoes_programadas y
         where y.origem = 'manual' and y.estado = 'programada'
      ) n
     where x.organization_id = n.organization_id
       and x.origem = 'manual'
       and x.estado = 'programada'
       and x.excluir_em = n.antiga
       and n.nova > n.antiga
    returning x.organization_id, n.antiga, n.nova
  ), auditadas as (
    insert into public.api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
    select a.organization_id, 'org.deletion_scheduled', 'organization', a.organization_id, true,
           jsonb_build_object('origem', 'prazo_extra', 'programacao', 'manual', 'excluir_em_antes', a.antiga, 'excluir_em', a.nova)
      from ajustadas a
  )
  select count(*) into v_manuais from ajustadas;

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
    select x.organization_id, x.excluir_em as antiga, c.motivo, c.fim_em,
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
    returning x.organization_id, a.antiga, a.nova_data, a.fim_em
  ), auditadas as (
    -- 1325: a data mudou por causa do prazo extra (o fim que vale é o do prazo).
    insert into public.api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
    select m.organization_id, 'org.deletion_scheduled', 'organization', m.organization_id, true,
           jsonb_build_object('origem', 'prazo_extra', 'programacao', 'automatica', 'excluir_em_antes', m.antiga, 'excluir_em', m.nova_data)
      from mudou m
      join public.billing_contracts bc on bc.organization_id = m.organization_id and bc.bloqueio_a_partir_de = m.fim_em
     where m.antiga is distinct from m.nova_data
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
    returning x.organization_id, x.excluir_em, exists (
      select 1 from public.billing_contracts bc
       where bc.organization_id = x.organization_id
         and bc.status in ('cancelada', 'suspensa')
         and bc.bloqueio_a_partir_de > now()
    ) as por_prazo
  ), auditadas as (
    insert into public.api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
    select a.organization_id, 'org.deletion_cancelled', 'organization', a.organization_id, true,
           jsonb_build_object('origem', 'prazo_extra', 'programacao', 'automatica', 'excluir_em_antes', a.excluir_em)
      from apagadas a
     where a.por_prazo
  )
  select count(*) filter (where not por_prazo), count(*) filter (where por_prazo)
    into v_apagadas, v_por_prazo
    from apagadas;

  return jsonb_build_object('programadas', v_novas, 'atualizadas', v_atualizadas, 'canceladas_por_reativacao', v_apagadas,
                            'canceladas_por_prazo', v_por_prazo, 'manuais_adiadas', v_manuais);
end;
$$;

comment on function public.fn_exclusao_sincronizar(integer) is
  '0959: cria, atualiza e apaga as programações AUTOMÁTICAS de exclusão conforme os contratos de hoje (fn_exclusao_candidatas). p_dias é a guarda após o fim da assinatura (90 a 365; piso e teto moram aqui, os mesmos da configuração). Não toca em programação manual nem na que está executando (0964). Devolve as contagens programadas, atualizadas e canceladas_por_reativacao. 1325: prazo extra no futuro tira a automática (canceladas_por_prazo; a que o admin cancelou à mão fica) e leva a manual programada para prazo + 31 dias, com avisos zerados (manuais_adiadas); cada efeito do prazo grava uma linha na auditoria.';

revoke execute on function public.fn_exclusao_sincronizar(integer) from public, anon, authenticated;
grant execute on function public.fn_exclusao_sincronizar(integer) to service_role;

-- ── 3. fn_exclusao_pode_executar (a guarda; iniciar e executar perguntam a ela com o contrato travado) ──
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
       and bc.status in ('atrasada', 'suspensa', 'cancelada')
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
    -- é a antiga e os avisos também. Espera a sincronização. A que já está executando não é redatada: ela retoma.
    if v_prog.estado = 'programada' and exists (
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
  -- 1325: reforço do trigger de reativação. A manual programada com a assinatura já terminada guarda o fim dela; se o
  -- contrato voltou, o cliente voltou a pagar. A programada com a assinatura valendo tem o campo nulo e vale
  -- enquanto ela não for cancelada: se for e depois voltar, quem tira a programação é o trigger de reativação.
  if v_prog.origem = 'manual' and v_prog.fim_da_assinatura_em is not null and not exists (
    select 1 from public.billing_contracts bc
     where bc.organization_id = p_org and bc.status in ('cancelada', 'suspensa')
  ) then
    return 'exclusao_org_reativada';
  end if;
  if not exists (select 1 from public.organizations where id = p_org) then
    return 'exclusao_org_inexistente';
  end if;
  return 'ok';
end;
$$;

comment on function public.fn_exclusao_pode_executar(uuid, boolean) is
  '0959: a guarda da exclusão, só de leitura. Devolve ok ou o código da recusa: exclusao_nao_programada, exclusao_cancelada, exclusao_ainda_nao_venceu, exclusao_org_reativada (a automática não é mais elegível), exclusao_sem_aviso_de_7_dias (a automática sem o aviso de 7 dias enfileirado), exclusao_org_inexistente. p_forcar (exclusão pedida à mão pelo admin da plataforma) só exige que a organização exista. 1325: exclusao_em_prazo_extra = contrato em atrasada, suspensa ou cancelada com bloqueio_a_partir_de no futuro (vale também para a manual); exclusao_ainda_nao_venceu também quando a data ainda não foi refeita depois de um prazo extra; exclusao_org_reativada também para a manual programada com a assinatura terminada cujo contrato voltou.';

revoke execute on function public.fn_exclusao_pode_executar(uuid, boolean) from public, anon, authenticated;
grant execute on function public.fn_exclusao_pode_executar(uuid, boolean) to service_role;

-- ── 4. fn_exclusao_programar ──
-- Assinatura nova: a de três argumentos sai, senão as duas ficariam ambíguas para quem chama. Num bloco só, que é um
-- comando só: nem sem transação existe um instante sem a função ou com ela exposta.
do $troca$
begin
drop function if exists public.fn_exclusao_programar(uuid, timestamptz, uuid);
create or replace function public.fn_exclusao_programar(
  p_org uuid,
  p_quando timestamptz,
  p_actor uuid,
  p_confirmar_assinatura_valendo boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_quando timestamptz;
  v_fim timestamptz;
begin
  if p_org is null or p_quando is null or p_actor is null then
    raise exception 'exclusao_dados_invalidos' using errcode = '22023';
  end if;
  if p_quando > now() + interval '10 years' then
    raise exception 'exclusao_data_invalida' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations where id = p_org) then
    raise exception 'exclusao_org_inexistente' using errcode = 'P0002';
  end if;

  -- 1325: o contrato é travado antes da linha (a mesma ordem de fn_exclusao_iniciar): um pagamento que está
  -- reativando agora termina antes e é visto aqui, ou espera e então remove esta programação.
  perform 1 from public.billing_contracts where organization_id = p_org for update;
  -- Com o contrato travado, a resposta não muda até o fim da transação: quem pagou entre o admin abrir a tela e
  -- confirmar é visto aqui. Organização sem contrato não tem assinatura valendo.
  if not coalesce(p_confirmar_assinatura_valendo, false) and exists (
    select 1 from public.billing_contracts
     where organization_id = p_org and status not in ('cancelada', 'suspensa')
  ) then
    raise exception 'exclusao_assinatura_valendo' using errcode = '55000';
  end if;
  v_quando := public.fn_exclusao_data_da_manual(p_org, p_quando);
  -- Com a assinatura já terminada, guarda o fim dela: é o que diz à guarda que esta manual não sobrevive à reativação.
  select coalesce(
           (select max(e.criado_em)
              from public.billing_contract_eventos e
             where e.contract_id = bc.id
               and e.tipo in ('estado', 'conferidor')
               and e.para = bc.status),
           bc.updated_at
         )
    into v_fim
    from public.billing_contracts bc
   where bc.organization_id = p_org and bc.status in ('cancelada', 'suspensa');

  insert into public.org_exclusoes_programadas
    (organization_id, origem, motivo, estado, fim_da_assinatura_em, excluir_em, programada_por)
  values (p_org, 'manual', 'manual', 'programada', v_fim, v_quando, p_actor)
  on conflict (organization_id) do update
    set origem = 'manual',
        motivo = 'manual',
        estado = 'programada',
        fim_da_assinatura_em = excluded.fim_da_assinatura_em,
        excluir_em = excluded.excluir_em,
        aviso_30_dias_em = null,
        aviso_7_dias_em = null,
        programada_por = excluded.programada_por,
        cancelada_por = null,
        cancelada_em = null
    where public.org_exclusoes_programadas.estado <> 'executando';

  if exists (select 1 from public.org_exclusoes_programadas where organization_id = p_org and estado = 'executando') then
    raise exception 'exclusao_em_execucao' using errcode = '22023';
  end if;

  return jsonb_build_object('organization_id', p_org, 'excluir_em', v_quando);
end;
$$;

comment on function public.fn_exclusao_programar(uuid, timestamptz, uuid, boolean) is
  '0959: o admin da plataforma programa (ou reprograma) a exclusão de QUALQUER organização para p_quando. Vira programação manual: a sincronização automática não a toca. "Excluir agora" é programar para agora e executar em seguida. 1325: devolve em excluir_em a data EFETIVA (fn_exclusao_data_da_manual: com prazo extra correndo, nunca antes de prazo + 31 dias). Com o contrato fora de cancelada/suspensa, recusa (55000, exclusao_assinatura_valendo) salvo p_confirmar_assinatura_valendo = true. O parâmetro tem padrão, então a chamada nomeada de três argumentos continua resolvendo.';

revoke execute on function public.fn_exclusao_programar(uuid, timestamptz, uuid, boolean) from public, anon, authenticated;
grant execute on function public.fn_exclusao_programar(uuid, timestamptz, uuid, boolean) to service_role;
  if exists (select 1 from pg_roles where rolname = 'agent_worker') then
    execute 'revoke execute on function public.fn_exclusao_programar(uuid, timestamptz, uuid, boolean) from agent_worker';
  end if;
end
$troca$;

-- ── 5. Reativar tira a exclusão manual programada ──
create or replace function public.fn_billing_contracts_barra_reativacao_em_exclusao()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_excluir_em timestamptz;
begin
  if old.status in ('cancelada', 'suspensa')
     and new.status not in ('cancelada', 'suspensa')
     and exists (
       select 1 from public.org_exclusoes_programadas x
        where x.organization_id = new.organization_id and x.estado = 'executando'
     )
  then
    raise exception 'billing_org_em_exclusao' using errcode = '55000';
  end if;
  -- 1325: voltou a pagar (ou foi reativada): a exclusão MANUAL programada sai junto, na mesma transação. A automática
  -- sai pela sincronização, e a guarda já a recusa. Vale também para a manual que o admin programou com a assinatura
  -- valendo, se depois disso a empresa cancelou e voltou. Só a auditoria é protegida: uma falha dela não derruba o
  -- pagamento, mas uma falha do delete derruba, porque a exclusão não pode sobreviver a quem pagou.
  if old.status in ('cancelada', 'suspensa') and new.status not in ('cancelada', 'suspensa') then
    delete from public.org_exclusoes_programadas
     where organization_id = new.organization_id and origem = 'manual' and estado = 'programada'
    returning excluir_em into v_excluir_em;
    if found then
      begin
        insert into public.api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
        values (new.organization_id, 'org.deletion_cancelled', 'organization', new.organization_id, true,
                jsonb_build_object('origem', 'reativacao', 'programacao', 'manual', 'excluir_em_antes', v_excluir_em,
                                   'contrato_de', old.status, 'contrato_para', new.status));
      exception when others then
        raise warning 'exclusao_reativacao_auditoria_falhou: organizacao=%, sqlerrm=%', new.organization_id, sqlerrm;
      end;
    end if;
  end if;
  return new;
end;
$$;

comment on function public.fn_billing_contracts_barra_reativacao_em_exclusao() is
  '0964: recusa tirar o contrato de cancelada/suspensa quando a exclusão dos dados da organização já está executando (billing_org_em_exclusao). Só olha a troca de estado; as transições entre cancelada e suspensa do conferidor diário passam. 1325: fora desse caso, a saída de cancelada/suspensa remove a exclusão MANUAL programada, com linha org.deletion_cancelled na auditoria.';

revoke execute on function public.fn_billing_contracts_barra_reativacao_em_exclusao() from public, anon, authenticated;

-- ── 6. fn_billing_estender_carencia (dar prazo muda a exclusão agendada na hora) ──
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

  -- 1325: a trava da sincronização ANTES do contrato. Ninguém que segura um contrato espera por ela, e a
  -- sincronização não trava contrato: a ordem é sempre trava, contrato, linha da exclusão.
  perform pg_advisory_xact_lock(hashtextextended('org_exclusoes_sincronizar', 0));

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

  -- 1325: a exclusão já começou (arquivos e conexões podem já ter saído): não há mais acesso para prorrogar.
  -- fn_exclusao_iniciar marca com o contrato travado, então aqui a resposta não muda até o fim da transação.
  if exists (
    select 1 from public.org_exclusoes_programadas
     where organization_id = p_org and estado = 'executando'
  ) then
    raise exception 'billing_carencia_exclusao_em_andamento' using errcode = '55000';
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

  -- 1325: quem ganha prazo tem acesso de novo, então a exclusão agendada muda na hora (a faixa e as telas param de
  -- mostrar a data velha). A automática sai e volta pela sincronização, com data e avisos novos, quando o prazo
  -- vencer; a que o admin cancelou à mão fica. A manual vai para a data de fn_exclusao_data_da_manual.
  if p_ate > now() and v_contract.status in ('atrasada', 'suspensa', 'cancelada') then
    with removida as (
      delete from public.org_exclusoes_programadas
       where organization_id = p_org and origem = 'automatica' and estado = 'programada'
      returning excluir_em
    )
    insert into public.api_audit_log
      (organization_id, actor_user_id, acting_as_platform_admin, action, resource_type, resource_id, bypassed_rls, metadata)
    select p_org, p_actor, p_actor is not null, 'org.deletion_cancelled', 'organization', p_org, true,
           jsonb_build_object('origem', 'prazo_extra', 'programacao', 'automatica', 'excluir_em_antes', r.excluir_em, 'prazo_ate', p_ate)
      from removida r;

    with adiada as (
      update public.org_exclusoes_programadas x
         set excluir_em = n.nova, aviso_30_dias_em = null, aviso_7_dias_em = null
        from (
          select y.organization_id, y.excluir_em as antiga, public.fn_exclusao_data_da_manual(p_org, y.excluir_em) as nova
            from public.org_exclusoes_programadas y
           where y.organization_id = p_org
        ) n
       where x.organization_id = n.organization_id
         and x.origem = 'manual'
         and x.estado = 'programada'
         and n.nova > n.antiga
      returning n.antiga, n.nova
    )
    insert into public.api_audit_log
      (organization_id, actor_user_id, acting_as_platform_admin, action, resource_type, resource_id, bypassed_rls, metadata)
    select p_org, p_actor, p_actor is not null, 'org.deletion_scheduled', 'organization', p_org, true,
           jsonb_build_object('origem', 'prazo_extra', 'programacao', 'manual', 'excluir_em_antes', a.antiga, 'excluir_em', a.nova, 'prazo_ate', p_ate)
      from adiada a;
  end if;

  return v_contract.bloqueio_a_partir_de;
end;
$$;

comment on function public.fn_billing_estender_carencia(uuid, timestamptz, uuid) is
  '0910, fase F7, lote 1b, D-069: adia billing_contracts.bloqueio_a_partir_de de UMA organização para p_ate, trocando a escrita direta que app/actions/admin/planoDaOrganizacao.ts (darCarenciaExtra) fazia com o cliente de serviço. Lê e escreve na MESMA transação sob select ... for update: sem janela entre leitura e escrita. Recusa (P0002) organização sem contrato ou sem bloqueio_a_partir_de programado; recusa (22023) data que não é posterior à carência atual (só ADIA). Grava um evento em billing_contract_eventos (tipo=carencia, motivo=carencia_extra, actor=p_actor) na MESMA transação. Devolve o bloqueio_a_partir_de ANTERIOR ao update. 1325: recusa (55000, billing_carencia_exclusao_em_andamento) quando a exclusão dos dados já começou. Com o contrato em atrasada, suspensa ou cancelada e data futura, tira a exclusão automática programada e leva a manual para prazo + 31 dias, com linha na auditoria.';

revoke execute on function public.fn_billing_estender_carencia(uuid, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.fn_billing_estender_carencia(uuid, timestamptz, uuid) to service_role;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'agent_worker') then
    execute 'revoke execute on function public.fn_billing_estender_carencia(uuid, timestamptz, uuid) from agent_worker';
  end if;
end
$$;

-- ── 7. fn_exclusao_candidatas (a regra) ──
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
  '0959: o instante em que o contrato entrou em cancelada/suspensa (último evento de estado em billing_contract_eventos; sem evento, updated_at do contrato). 1325: na automática, quando houve prazo extra depois disso, é o fim do prazo; na manual, vem preenchido se ela foi programada com a assinatura já terminada (e então não sobrevive à reativação) e nulo se a assinatura estava valendo (se a empresa cancelar e depois voltar a pagar, essa também sai).';

-- ── 8. Prazo por outro caminho com a exclusão já começada: aviso ao admin ──
create or replace function public.fn_billing_contracts_prazo_com_exclusao_em_andamento()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.bloqueio_a_partir_de is distinct from old.bloqueio_a_partir_de
     and new.bloqueio_a_partir_de > now()
     and exists (
       select 1 from public.org_exclusoes_programadas x
        where x.organization_id = new.organization_id and x.estado = 'executando'
     )
  then
    -- O aviso nunca derruba quem deu o prazo.
    begin
      insert into public.billing_trigger_alarmes (organization_id, gatilho, falha)
      values (
        new.organization_id,
        'fn_billing_contracts_prazo_com_exclusao_em_andamento',
        'A exclusão dos dados desta empresa já tinha começado quando ela ganhou prazo até '
          || to_char(new.bloqueio_a_partir_de at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI')
          || '. O banco não será apagado até lá; arquivos e conexões podem já ter saído. Depois do prazo, a exclusão continua.'
      );
    exception when others then
      raise warning 'exclusao_prazo_alarme_falhou: organizacao=%, sqlerrm=%', new.organization_id, sqlerrm;
    end;
  end if;
  return new;
end;
$$;

comment on function public.fn_billing_contracts_prazo_com_exclusao_em_andamento() is
  '1325: a empresa ganhou prazo por outro caminho (fn_billing_estender_carencia recusa) com a exclusão dos dados já executando. A guarda segura o banco até o prazo vencer; esta linha em billing_trigger_alarmes avisa o admin da plataforma (/admin/sistema/falhas-do-plano).';

revoke execute on function public.fn_billing_contracts_prazo_com_exclusao_em_andamento() from public, anon, authenticated;

-- create or replace, e não drop + create: se a trava não vier a tempo, o gatilho que já existe fica como estava.
set lock_timeout = '3s';
create or replace trigger trg_billing_contracts_prazo_com_exclusao_em_andamento
  after update of bloqueio_a_partir_de on public.billing_contracts
  for each row execute function public.fn_billing_contracts_prazo_com_exclusao_em_andamento();
reset lock_timeout;

notify pgrst, 'reload schema';
