-- manifest: **Aviso da Central segue o que ele aponta.** O aviso endereçado a uma pessoa é lido só por ela. O aviso de um cliente (conversa, caso, proposta, negócio, contato, compromisso, tarefa, acompanhamento) é lido pelo atendente que alcança aquele cliente; os avisos da empresa (conexão, agente, orçamento, plano, cobrança, filas) seguem à vista da equipe. Gerente, administrador e observador continuam vendo tudo o que não é endereçado a outra pessoa.
--
-- Adaptação de parte da migration 9793 do oficial. PODE SER APLICADA COM O CÓDIGO ANTERIOR (2.35.5) NO AR: ele lê
-- a Central com o servidor, então na tela o recorte só passa a valer com o código novo. O código novo depende
-- desta migration para recortar.
-- Tipo de aviso novo: classifique em `fn_aviso_ao_alcance` (o que ela não conhece é de gerente ou acima).

-- Diz SÓ se o que o aviso aponta ainda existe na organização, para separar "não está à vista de quem lê" de "já
-- foi apagado": o aviso do que foi apagado continua na lista, para alguém poder resolvê-lo. Quem não é da
-- organização recebe `true`, que não abre nada. `ficha_do_contato` não é tipo de aviso: pergunta se o contato tem
-- negócio ou conversa.
create or replace function public.fn_aviso_aponta_para_algo_que_existe(
  p_org uuid,
  p_ref_kind text,
  p_ref_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_ref_kind = 'conversation' and exists (
      select 1 from public.conversations c where c.id = p_ref_id and c.organization_id = p_org) then true
    when p_ref_kind = 'agent_case' and exists (
      select 1 from public.agent_cases k where k.id = p_ref_id and k.organization_id = p_org) then true
    when p_ref_kind = 'proposal' and exists (
      select 1 from public.crm_proposals p where p.id = p_ref_id and p.organization_id = p_org) then true
    when p_ref_kind = 'lead' and exists (
      select 1 from public.crm_leads l where l.id = p_ref_id and l.organization_id = p_org) then true
    when p_ref_kind in ('contact', 'jailbreak_escalation', 'lgpd_escalation') and exists (
      select 1 from public.contacts k where k.id = p_ref_id and k.organization_id = p_org) then true
    when p_ref_kind = 'followup_enrollment' and exists (
      select 1 from public.followup_enrollments e where e.id = p_ref_id and e.organization_id = p_org) then true
    when p_ref_kind = 'appointment' and exists (
      select 1 from public.calendar_appointments a where a.id = p_ref_id and a.organization_id = p_org) then true
    when p_ref_kind = 'task' and exists (
      select 1 from public.crm_tasks t where t.id = p_ref_id and t.organization_id = p_org) then true
    when p_ref_kind = 'ficha_do_contato' and (
      exists (select 1 from public.crm_leads l where l.contact_id = p_ref_id and l.organization_id = p_org)
      or exists (select 1 from public.conversations c where c.contact_id = p_ref_id and c.organization_id = p_org)) then true
    else p_org not in (select public.fn_user_org_ids())
  end
$$;
revoke execute on function public.fn_aviso_aponta_para_algo_que_existe(uuid, text, uuid) from public, anon;
grant  execute on function public.fn_aviso_aponta_para_algo_que_existe(uuid, text, uuid) to authenticated, service_role;

-- Este aviso está ao alcance de quem lê? Chamada só para quem NÃO tem visão da organização inteira.
--   . avisos da EMPRESA são de toda a equipe (lista explícita, vigiada pelo invariante desta migration);
--   . avisos de um CLIENTE seguem a ficha apontada, com a RLS dela. Contato e acompanhamento seguem o negócio ou a
--     conversa do contato; sem nenhum dos dois, basta o contato;
--   . o destinatário recebe o aviso dele mesmo quando a ficha não está à sua vista, menos conversa, caso e proposta;
--   . o que aponta para algo apagado continua na lista;
--   . tipo desconhecido é de gerente ou acima.
-- `jailbreak_escalation` e `lgpd_escalation` guardam o id do CONTATO.
-- SECURITY INVOKER de propósito: quem decide é a RLS de cada tabela, com a sessão de quem lê. Em plpgsql cada linha
-- roda só a consulta do seu tipo.
create or replace function public.fn_aviso_ao_alcance(
  p_org uuid,
  p_ref_kind text,
  p_ref_id uuid,
  p_para uuid
)
returns boolean
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_contato uuid;
begin
  if p_ref_kind is null or p_ref_kind in (
    'organization', 'plano', 'ai_budget', 'ai_agent', 'ai_provider_credential', 'ai_knowledge_source',
    'cache_hit_ratio', 'followup_flow', 'followup_flow_pointer', 'job_queue', 'cron_jobs', 'channel_session',
    'number_health', 'janela_de_envio_fechada', 'agenda_reminder_sender',
    'billing_limite', 'billing_carteira', 'billing_assinatura') then
    return true;
  end if;
  if p_para = auth.uid() and p_ref_kind not in ('conversation', 'agent_case', 'proposal') then
    return true;
  end if;

  if p_ref_kind = 'conversation' then
    if exists (select 1 from public.conversations c where c.id = p_ref_id and c.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'agent_case' then
    if exists (select 1 from public.agent_cases k where k.id = p_ref_id and k.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'proposal' then
    if exists (select 1 from public.crm_proposals p where p.id = p_ref_id and p.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'lead' then
    if exists (select 1 from public.crm_leads l where l.id = p_ref_id and l.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'appointment' then
    if exists (select 1 from public.calendar_appointments a where a.id = p_ref_id and a.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'task' then
    if exists (select 1 from public.crm_tasks t where t.id = p_ref_id and t.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind in ('contact', 'jailbreak_escalation', 'lgpd_escalation', 'followup_enrollment') then
    if p_ref_kind = 'followup_enrollment' then
      select e.contact_id into v_contato
        from public.followup_enrollments e where e.id = p_ref_id and e.organization_id = p_org;
    else
      select k.id into v_contato
        from public.contacts k where k.id = p_ref_id and k.organization_id = p_org;
    end if;
    if v_contato is not null then
      if exists (select 1 from public.crm_leads l where l.contact_id = v_contato and l.organization_id = p_org) then
        return true;
      end if;
      if exists (select 1 from public.conversations c where c.contact_id = v_contato and c.organization_id = p_org) then
        return true;
      end if;
      return not public.fn_aviso_aponta_para_algo_que_existe(p_org, 'ficha_do_contato', v_contato);
    end if;
  else
    return public.fn_is_platform_admin() or public.fn_role_at_least(p_org, 'manager');
  end if;

  return not public.fn_aviso_aponta_para_algo_que_existe(p_org, p_ref_kind, p_ref_id);
end
$$;
revoke execute on function public.fn_aviso_ao_alcance(uuid, text, uuid, uuid) from public, anon;
grant  execute on function public.fn_aviso_ao_alcance(uuid, text, uuid, uuid) to authenticated, service_role;

do $hb_1316_avisos$
begin
  perform set_config('lock_timeout', '3s', true);
  drop policy if exists agent_inbox_items_segue_o_que_aponta on public.agent_inbox_items;
  create policy agent_inbox_items_segue_o_que_aponta on public.agent_inbox_items
    as restrictive for select to authenticated
    using (
      (para_user_id is null or para_user_id = (select auth.uid()))
      and (organization_id in (select public.fn_orgs_com_visao_total())
        or public.fn_aviso_ao_alcance(organization_id, ref_kind, ref_id, para_user_id)));
end
$hb_1316_avisos$;

notify pgrst, 'reload schema';
