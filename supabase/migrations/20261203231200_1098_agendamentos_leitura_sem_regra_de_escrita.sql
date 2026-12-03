-- manifest: Porte da parte de calendar_appointments da 9613 do oficial (#5422, fatia 3), que ficou fora da 1094: a leitura dos agendamentos deixa de pagar a regra de ESCRITA. `calendar_appointments_write` era `for all`, que vale também para SELECT; somada por OR à de leitura, `fn_role_at_least`, `fn_can_view_appointment` e `fn_colegas_podem_mexer_na_agenda` (security definer, uma chamada por linha) entravam em toda leitura da agenda. A MESMA expressão vira `_insert`, `_write` (UPDATE) e `_delete`; o `fn_is_platform_admin_full()` vai para `(select …)`, como na 1094 (sem coluna, mesmo valor, uma vez por consulta). As restritivas `service_appointments_native_*` não mudam. Gate: `tests/invariants/agenda-leitura-nao-avalia-a-regra-de-escrita.test.ts`.
-- 1098: a leitura dos agendamentos não avalia a regra de escrita (porte da 9613 do oficial, fork Hiperbold).
--
-- Conferido antes do porte: `calendar_appointments_write` no baseline do fork (última definição,
-- bloco da 0680) tem o mesmo predicado que o oficial tinha antes da 9613. Idempotente:
-- `drop policy if exists` antes de cada `create policy`. Espelho: bloco `(migration 1098)` no
-- apêndice do `supabase/baseline.sql`.

drop policy if exists calendar_appointments_write on public.calendar_appointments;
create policy calendar_appointments_write on public.calendar_appointments
  for update using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_appointment(organization_id, owner_user_id)
             or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  ) with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_appointment(organization_id, owner_user_id)
             or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  );

drop policy if exists calendar_appointments_insert on public.calendar_appointments;
create policy calendar_appointments_insert on public.calendar_appointments
  for insert with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_appointment(organization_id, owner_user_id)
             or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  );

drop policy if exists calendar_appointments_delete on public.calendar_appointments;
create policy calendar_appointments_delete on public.calendar_appointments
  for delete using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_appointment(organization_id, owner_user_id)
             or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  );
