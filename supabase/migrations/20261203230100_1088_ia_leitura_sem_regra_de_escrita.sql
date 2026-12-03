-- manifest: Porte da 9602 do oficial (#5422, fatia 1): a leitura de as 11 tabelas de IA deixa de pagar a regra de ESCRITA. A policy de escrita era `for all`, que vale também para SELECT; somada por OR à de leitura, o helper de escrita (security definer, uma chamada por linha) entrava em toda leitura. A MESMA expressão vira três policies (`_insert` com o WITH CHECK, `_write` como UPDATE com USING e WITH CHECK, `_delete` com o USING); o nome `_write` fica no UPDATE, que é o que as cercas conferem. Escrita contida na leitura, então o alcance não muda. Gate: `tests/invariants/ia-leitura-nao-avalia-a-regra-de-escrita.test.ts`.
-- 1088: a leitura de IA não avalia a regra de escrita (porte da 9602 do oficial, fork Hiperbold).
--
-- Conferido antes do porte: as policies destas tabelas no baseline do fork (última definição) são
-- iguais às que o oficial tinha antes da 9602. Idempotente: `drop policy if exists` antes de cada
-- `create policy`. Espelho: bloco `(migration 1088)` no apêndice do `supabase/baseline.sql`.

drop policy if exists tenant_isolation_ai_agents_write on public.ai_agents;
create policy tenant_isolation_ai_agents_write on public.ai_agents
  for update using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  ) with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_agents_insert on public.ai_agents;
create policy tenant_isolation_ai_agents_insert on public.ai_agents
  for insert with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_agents_delete on public.ai_agents;
create policy tenant_isolation_ai_agents_delete on public.ai_agents
  for delete using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_agent_versions_write on public.ai_agent_versions;
create policy tenant_isolation_ai_agent_versions_write on public.ai_agent_versions
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_agent_versions_insert on public.ai_agent_versions;
create policy tenant_isolation_ai_agent_versions_insert on public.ai_agent_versions
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_agent_versions_delete on public.ai_agent_versions;
create policy tenant_isolation_ai_agent_versions_delete on public.ai_agent_versions
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_budgets_write on public.ai_budgets;
create policy tenant_isolation_ai_budgets_write on public.ai_budgets
  for update using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  ) with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_budgets_insert on public.ai_budgets;
create policy tenant_isolation_ai_budgets_insert on public.ai_budgets
  for insert with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_budgets_delete on public.ai_budgets;
create policy tenant_isolation_ai_budgets_delete on public.ai_budgets
  for delete using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_chunks_write on public.ai_chunks;
create policy tenant_isolation_ai_chunks_write on public.ai_chunks
  for update using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  ) with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_chunks_insert on public.ai_chunks;
create policy tenant_isolation_ai_chunks_insert on public.ai_chunks
  for insert with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_chunks_delete on public.ai_chunks;
create policy tenant_isolation_ai_chunks_delete on public.ai_chunks
  for delete using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_faq_items_write on public.ai_faq_items;
create policy tenant_isolation_ai_faq_items_write on public.ai_faq_items
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  );

drop policy if exists tenant_isolation_ai_faq_items_insert on public.ai_faq_items;
create policy tenant_isolation_ai_faq_items_insert on public.ai_faq_items
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  );

drop policy if exists tenant_isolation_ai_faq_items_delete on public.ai_faq_items;
create policy tenant_isolation_ai_faq_items_delete on public.ai_faq_items
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  );

drop policy if exists tenant_isolation_ai_knowledge_sources_write on public.ai_knowledge_sources;
create policy tenant_isolation_ai_knowledge_sources_write on public.ai_knowledge_sources
  for update using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager'))
    or (select public.fn_is_platform_admin_full())
  ) with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_knowledge_sources_insert on public.ai_knowledge_sources;
create policy tenant_isolation_ai_knowledge_sources_insert on public.ai_knowledge_sources
  for insert with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_knowledge_sources_delete on public.ai_knowledge_sources;
create policy tenant_isolation_ai_knowledge_sources_delete on public.ai_knowledge_sources
  for delete using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_kbv_write on public.ai_knowledge_versions;
create policy tenant_isolation_ai_kbv_write on public.ai_knowledge_versions
  for update using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  ) with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_kbv_insert on public.ai_knowledge_versions;
create policy tenant_isolation_ai_kbv_insert on public.ai_knowledge_versions
  for insert with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_kbv_delete on public.ai_knowledge_versions;
create policy tenant_isolation_ai_kbv_delete on public.ai_knowledge_versions
  for delete using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_provider_credentials_write on public.ai_provider_credentials;
create policy tenant_isolation_ai_provider_credentials_write on public.ai_provider_credentials
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_provider_credentials_insert on public.ai_provider_credentials;
create policy tenant_isolation_ai_provider_credentials_insert on public.ai_provider_credentials
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_provider_credentials_delete on public.ai_provider_credentials;
create policy tenant_isolation_ai_provider_credentials_delete on public.ai_provider_credentials
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_purpose_bindings_write on public.ai_purpose_bindings;
create policy tenant_isolation_ai_purpose_bindings_write on public.ai_purpose_bindings
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_purpose_bindings_insert on public.ai_purpose_bindings;
create policy tenant_isolation_ai_purpose_bindings_insert on public.ai_purpose_bindings
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_purpose_bindings_delete on public.ai_purpose_bindings;
create policy tenant_isolation_ai_purpose_bindings_delete on public.ai_purpose_bindings
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_router_members_write on public.ai_router_members;
create policy tenant_isolation_ai_router_members_write on public.ai_router_members
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_router_members_insert on public.ai_router_members;
create policy tenant_isolation_ai_router_members_insert on public.ai_router_members
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_router_members_delete on public.ai_router_members;
create policy tenant_isolation_ai_router_members_delete on public.ai_router_members
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_routers_write on public.ai_routers;
create policy tenant_isolation_ai_routers_write on public.ai_routers
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_routers_insert on public.ai_routers;
create policy tenant_isolation_ai_routers_insert on public.ai_routers
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_routers_delete on public.ai_routers;
create policy tenant_isolation_ai_routers_delete on public.ai_routers
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );
