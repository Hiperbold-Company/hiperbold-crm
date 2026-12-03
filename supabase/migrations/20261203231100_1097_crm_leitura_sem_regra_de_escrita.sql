-- manifest: Porte da 9620 do oficial (#5422, fatia 7): a leitura de crm_pipelines, crm_stages, crm_tasks, crm_proposal_items e crm_lead_attachments deixa de pagar a regra de ESCRITA. A policy de escrita era `for all`, que vale também para SELECT; somada por OR à de leitura, os helpers de escrita (security definer, uma chamada por linha) entravam em toda leitura do funil, da tarefa, da proposta e do anexo. A MESMA expressão vira três policies (`_insert` com o WITH CHECK, `_write` como UPDATE com USING e WITH CHECK, `_delete` com o USING); o nome `_write` fica no UPDATE, que é o que as cercas conferem. Escrita contida na leitura nas cinco, então o alcance não muda. Gate: `tests/invariants/crm-leitura-nao-avalia-a-regra-de-escrita.test.ts`.
-- 1097: a leitura do bloco do CRM não avalia a regra de escrita (porte da 9620 do oficial, fork Hiperbold).
--
-- Conferido antes do porte: as policies de escrita destas tabelas no baseline do fork (última
-- definição) têm o mesmo predicado que o oficial tinha antes da 9620; o texto abaixo é o do fork.
-- Idempotente: `drop policy if exists` antes de cada `create policy`. Espelho: bloco
-- `(migration 1097)` no apêndice do `supabase/baseline.sql`.

drop policy if exists crm_pipelines_manager_write on public.crm_pipelines;
create policy crm_pipelines_manager_write on public.crm_pipelines
  for update using (
    public.fn_is_platform_admin_full()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  ) with check (
    public.fn_is_platform_admin_full()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists crm_pipelines_manager_insert on public.crm_pipelines;
create policy crm_pipelines_manager_insert on public.crm_pipelines
  for insert with check (
    public.fn_is_platform_admin_full()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists crm_pipelines_manager_delete on public.crm_pipelines;
create policy crm_pipelines_manager_delete on public.crm_pipelines
  for delete using (
    public.fn_is_platform_admin_full()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists crm_stages_manager_write on public.crm_stages;
create policy crm_stages_manager_write on public.crm_stages
  for update using (
    public.fn_is_platform_admin_full()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  ) with check (
    public.fn_is_platform_admin_full()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists crm_stages_manager_insert on public.crm_stages;
create policy crm_stages_manager_insert on public.crm_stages
  for insert with check (
    public.fn_is_platform_admin_full()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists crm_stages_manager_delete on public.crm_stages;
create policy crm_stages_manager_delete on public.crm_stages
  for delete using (
    public.fn_is_platform_admin_full()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists crm_tasks_write on public.crm_tasks;
create policy crm_tasks_write on public.crm_tasks
  for update using (
    public.fn_is_platform_admin_full()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_task(organization_id, assigned_to, created_by)
             or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  ) with check (
    public.fn_is_platform_admin_full()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_task(organization_id, assigned_to, created_by)
             or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  );

drop policy if exists crm_tasks_insert on public.crm_tasks;
create policy crm_tasks_insert on public.crm_tasks
  for insert with check (
    public.fn_is_platform_admin_full()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_task(organization_id, assigned_to, created_by)
             or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  );

drop policy if exists crm_tasks_delete on public.crm_tasks;
create policy crm_tasks_delete on public.crm_tasks
  for delete using (
    public.fn_is_platform_admin_full()
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_task(organization_id, assigned_to, created_by)
             or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  );

drop policy if exists crm_proposal_items_write on public.crm_proposal_items;
create policy crm_proposal_items_write on public.crm_proposal_items
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (select 1 from public.crm_proposals p
                   where p.id = crm_proposal_items.proposal_id
                     and p.organization_id = crm_proposal_items.organization_id
                     and p.status = 'rascunho')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (select 1 from public.crm_proposals p
                   where p.id = crm_proposal_items.proposal_id
                     and p.organization_id = crm_proposal_items.organization_id
                     and p.status = 'rascunho')
  );

drop policy if exists crm_proposal_items_insert on public.crm_proposal_items;
create policy crm_proposal_items_insert on public.crm_proposal_items
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (select 1 from public.crm_proposals p
                   where p.id = crm_proposal_items.proposal_id
                     and p.organization_id = crm_proposal_items.organization_id
                     and p.status = 'rascunho')
  );

drop policy if exists crm_proposal_items_delete on public.crm_proposal_items;
create policy crm_proposal_items_delete on public.crm_proposal_items
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (select 1 from public.crm_proposals p
                   where p.id = crm_proposal_items.proposal_id
                     and p.organization_id = crm_proposal_items.organization_id
                     and p.status = 'rascunho')
  );

drop policy if exists tenant_isolation_crm_lead_attachments_write on public.crm_lead_attachments;
create policy tenant_isolation_crm_lead_attachments_write on public.crm_lead_attachments
  for update to authenticated using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (
        select 1 from public.crm_leads l
         where l.id = crm_lead_attachments.lead_id
           and l.organization_id = crm_lead_attachments.organization_id
      )
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (
        select 1 from public.crm_leads l
         where l.id = crm_lead_attachments.lead_id
           and l.organization_id = crm_lead_attachments.organization_id
      )
  );

drop policy if exists tenant_isolation_crm_lead_attachments_insert on public.crm_lead_attachments;
create policy tenant_isolation_crm_lead_attachments_insert on public.crm_lead_attachments
  for insert to authenticated with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (
        select 1 from public.crm_leads l
         where l.id = crm_lead_attachments.lead_id
           and l.organization_id = crm_lead_attachments.organization_id
      )
  );

drop policy if exists tenant_isolation_crm_lead_attachments_delete on public.crm_lead_attachments;
create policy tenant_isolation_crm_lead_attachments_delete on public.crm_lead_attachments
  for delete to authenticated using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (
        select 1 from public.crm_leads l
         where l.id = crm_lead_attachments.lead_id
           and l.organization_id = crm_lead_attachments.organization_id
      )
  );
