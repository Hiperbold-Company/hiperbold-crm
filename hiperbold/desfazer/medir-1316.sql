\set ON_ERROR_STOP on
-- SÓ LEITURA. Três consultas.
begin read only;
-- 1. Todo tipo de aviso existente. Tipo com classe 'NAO CLASSIFICADO' some para o atendente (só gerente ou acima):
--    avise antes de aplicar se aparecer algum além de `access_request` (pedido de acesso, endereçado a quem decide).
select ref_kind, count(*) total, count(*) filter (where status = 'open') abertos,
  case when ref_kind is null or ref_kind in ('organization','plano','ai_budget','ai_agent','ai_provider_credential','ai_knowledge_source','cache_hit_ratio','followup_flow','followup_flow_pointer','job_queue','cron_jobs','channel_session','number_health','janela_de_envio_fechada','agenda_reminder_sender','catalog_feed_source','billing_limite','billing_carteira','billing_assinatura') then 'da empresa'
       when ref_kind in ('conversation','agent_case','proposal','lead','appointment','task','contact','jailbreak_escalation','lgpd_escalation','followup_enrollment') then 'de um cliente'
       else 'NAO CLASSIFICADO' end classe
  from public.agent_inbox_items group by 1, 4 order by 2 desc;
-- 2. Custo: avisos abertos por empresa (a contagem do atendente confere um a um os de cliente).
select organization_id, count(*) abertos,
       count(*) filter (where ref_kind in ('conversation','agent_case','proposal','lead','appointment','task','contact','jailbreak_escalation','lgpd_escalation','followup_enrollment')) de_cliente
  from public.agent_inbox_items where status = 'open' group by 1 order by 2 desc limit 10;
-- 3. Avisos abertos de conversa que saem da vista de cada atendente.
select i.organization_id, uo.user_id, coalesce(o.settings->>'visibility_mode','own_and_unassigned') modo,
       count(*) abertos_de_conversa,
       count(*) filter (where not (coalesce(o.settings->>'visibility_mode','own_and_unassigned') = 'all'
         or c.assigned_to_user_id = uo.user_id
         or (coalesce(o.settings->>'visibility_mode','own_and_unassigned') = 'own_and_unassigned' and c.assigned_to_user_id is null)
         or exists (select 1 from public.conversation_participants p where p.conversation_id = c.id and p.user_id = uo.user_id and p.left_at is null))) saem_da_vista
  from public.agent_inbox_items i
  join public.conversations c on c.id = i.ref_id and c.organization_id = i.organization_id
  join public.organizations o on o.id = i.organization_id
  join public.user_organizations uo on uo.organization_id = i.organization_id and uo.revoked_at is null and uo.role = 'agent'
 where i.status = 'open' and i.ref_kind = 'conversation' and i.para_user_id is null
 group by 1,2,3 order by 5 desc;
rollback;
