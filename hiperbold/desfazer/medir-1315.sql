\set ON_ERROR_STOP on
-- SÓ LEITURA. Quantas linhas saem da vista de cada atendente (papel agent) com a 1315. Sem linhas = ninguém perde nada.
begin read only;
with membro as (
  select uo.organization_id org, uo.user_id uid, coalesce(o.settings->>'visibility_mode','own_and_unassigned') modo
    from public.user_organizations uo join public.organizations o on o.id = uo.organization_id
   where uo.revoked_at is null and uo.role = 'agent'),
conv as (
  select m.org, m.uid, c.id from membro m join public.conversations c on c.organization_id = m.org
   where m.modo = 'all' or c.assigned_to_user_id = m.uid
      or (m.modo = 'own_and_unassigned' and c.assigned_to_user_id is null)
      or exists (select 1 from public.conversation_participants p
                  where p.conversation_id = c.id and p.user_id = m.uid and p.left_at is null)),
neg as (
  select m.org, m.uid, l.id from membro m join public.crm_leads l on l.organization_id = m.org
   where m.modo = 'all' or l.owner_user_id = m.uid
      or (m.modo = 'own_and_unassigned' and l.owner_user_id is null))
select 'propostas' o_que, m.org, m.uid, m.modo, count(*) total,
       count(*) filter (where not (p.lead_id is null and p.conversation_id is null)
         and not exists (select 1 from neg n where n.uid = m.uid and n.org = m.org and n.id = p.lead_id)
         and not exists (select 1 from conv c where c.uid = m.uid and c.org = m.org and c.id = p.conversation_id)) saem_da_vista
  from membro m join public.crm_proposals p on p.organization_id = m.org group by 1,2,3,4
union all
select 'andamentos de caso', m.org, m.uid, m.modo, count(*),
       count(*) filter (where not exists (select 1 from conv c where c.uid = m.uid and c.org = m.org and c.id = k.conversation_id))
  from membro m join public.agent_case_events e on e.organization_id = m.org
  join public.agent_cases k on k.id = e.case_id group by 1,2,3,4
order by saem_da_vista desc;
rollback;
