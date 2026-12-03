-- manifest: Porte da 9613 do oficial (#5422, fatia 3): a leitura de calendar_event_types e calendar_availability_exceptions deixa de pagar a regra de ESCRITA. A policy de escrita era `for all`, que vale também para SELECT; somada por OR à de leitura, o helper de escrita (security definer, uma chamada por linha) entrava em toda leitura. A MESMA expressão vira três policies (`_insert` com o WITH CHECK, `_write` como UPDATE com USING e WITH CHECK, `_delete` com o USING); o nome `_write` fica no UPDATE, que é o que as cercas conferem. Escrita contida na leitura, então o alcance não muda. `calendar_appointments` fica de fora do porte. Gate: `tests/invariants/agenda-leitura-nao-avalia-a-regra-de-escrita.test.ts`.
-- 1094: a leitura de agenda não avalia a regra de escrita (porte da 9613 do oficial, fork Hiperbold).
--
-- Conferido antes do porte: as policies destas tabelas no baseline do fork (última definição) são
-- iguais às que o oficial tinha antes da 9613. Idempotente: `drop policy if exists` antes de cada
-- `create policy`. Espelho: bloco `(migration 1094)` no apêndice do `supabase/baseline.sql`.

drop policy if exists calendar_event_types_write on public.calendar_event_types;
create policy calendar_event_types_write on public.calendar_event_types
  for update using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists calendar_event_types_insert on public.calendar_event_types;
create policy calendar_event_types_insert on public.calendar_event_types
  for insert with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists calendar_event_types_delete on public.calendar_event_types;
create policy calendar_event_types_delete on public.calendar_event_types
  for delete using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists calendar_availability_exceptions_write on public.calendar_availability_exceptions;
create policy calendar_availability_exceptions_write on public.calendar_availability_exceptions
  for update using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and (user_id = (select auth.uid())
             or public.fn_role_at_least(organization_id, 'manager')))
  )
  with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and (user_id = (select auth.uid())
             or public.fn_role_at_least(organization_id, 'manager')))
  );

drop policy if exists calendar_availability_exceptions_insert on public.calendar_availability_exceptions;
create policy calendar_availability_exceptions_insert on public.calendar_availability_exceptions
  for insert with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and (user_id = (select auth.uid())
             or public.fn_role_at_least(organization_id, 'manager')))
  );

drop policy if exists calendar_availability_exceptions_delete on public.calendar_availability_exceptions;
create policy calendar_availability_exceptions_delete on public.calendar_availability_exceptions
  for delete using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and (user_id = (select auth.uid())
             or public.fn_role_at_least(organization_id, 'manager')))
  );
