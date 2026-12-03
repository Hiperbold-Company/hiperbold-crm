-- manifest: Porte da 9619 do oficial (#5422, fatia 6): a leitura de tenant_integrations, webhook_sources, org_guardrail_layers e org_voice_calls deixa de pagar a regra de ESCRITA. A policy de escrita era `for all`, que vale também para SELECT; somada por OR à de leitura, o helper de escrita (security definer, uma chamada por linha) entrava em toda leitura. A MESMA expressão vira três policies (`_insert` com o WITH CHECK, `_write` como UPDATE com USING e WITH CHECK, `_delete` com o USING); o nome `_write` fica no UPDATE, que é o que as cercas conferem. Escrita contida na leitura, então o alcance não muda. `api_tokens` fica de fora: no fork só o servidor escreve nela (0962), sem policy de escrita para a sessão. Gate: `tests/invariants/admin-do-tenant-leitura-nao-avalia-a-regra-de-escrita.test.ts`.
-- 1095: a leitura de administração do tenant não avalia a regra de escrita (porte da 9619 do oficial, fork Hiperbold).
--
-- Conferido antes do porte: as policies destas tabelas no baseline do fork (última definição) são
-- iguais às que o oficial tinha antes da 9619. Idempotente: `drop policy if exists` antes de cada
-- `create policy`. Espelho: bloco `(migration 1095)` no apêndice do `supabase/baseline.sql`.

drop policy if exists tenant_integrations_admin_write on public.tenant_integrations;
create policy tenant_integrations_admin_write on public.tenant_integrations
  for update using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists tenant_integrations_admin_insert on public.tenant_integrations;
create policy tenant_integrations_admin_insert on public.tenant_integrations
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists tenant_integrations_admin_delete on public.tenant_integrations;
create policy tenant_integrations_admin_delete on public.tenant_integrations
  for delete using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists webhook_sources_manager_write on public.webhook_sources;
create policy webhook_sources_manager_write on public.webhook_sources
  for update using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists webhook_sources_manager_insert on public.webhook_sources;
create policy webhook_sources_manager_insert on public.webhook_sources
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists webhook_sources_manager_delete on public.webhook_sources;
create policy webhook_sources_manager_delete on public.webhook_sources
  for delete using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists org_guardrail_layers_admin_write on public.org_guardrail_layers;
create policy org_guardrail_layers_admin_write on public.org_guardrail_layers
  for update using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists org_guardrail_layers_admin_insert on public.org_guardrail_layers;
create policy org_guardrail_layers_admin_insert on public.org_guardrail_layers
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists org_guardrail_layers_admin_delete on public.org_guardrail_layers;
create policy org_guardrail_layers_admin_delete on public.org_guardrail_layers
  for delete using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists org_voice_calls_admin_write on public.org_voice_calls;
create policy org_voice_calls_admin_write on public.org_voice_calls
  for update using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists org_voice_calls_admin_insert on public.org_voice_calls;
create policy org_voice_calls_admin_insert on public.org_voice_calls
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists org_voice_calls_admin_delete on public.org_voice_calls;
create policy org_voice_calls_admin_delete on public.org_voice_calls
  for delete using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );
