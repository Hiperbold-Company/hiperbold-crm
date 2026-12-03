-- manifest: Porte da 9622 do oficial (#5422, fatia 9): a leitura de lgpd_requests e merge_queue deixa de pagar a regra de ESCRITA. A policy de escrita era `for all`, que vale também para SELECT; somada por OR à de leitura, o helper de escrita (security definer, uma chamada por linha) entrava em toda leitura. A MESMA expressão vira três policies (`_insert` com o WITH CHECK, `_write` como UPDATE com USING e WITH CHECK, `_delete` com o USING); o nome `_write` fica no UPDATE, que é o que as cercas conferem. Escrita contida na leitura, então o alcance não muda. `orders` e `channel_session_warmup` ficam de fora (o fork tem outro desenho de policy nelas). Gate: `tests/invariants/pedido-lgpd-fusao-e-aquecimento-leitura-nao-avalia-a-regra-de-escrita.test.ts`.
-- 1093: a leitura de pedido de titular e fila de fusão não avalia a regra de escrita (porte da 9622 do oficial, fork Hiperbold).
--
-- Conferido antes do porte: as policies destas tabelas no baseline do fork (última definição) são
-- iguais às que o oficial tinha antes da 9622. Idempotente: `drop policy if exists` antes de cada
-- `create policy`. Espelho: bloco `(migration 1093)` no apêndice do `supabase/baseline.sql`.

drop policy if exists lgpd_requests_admin_write on public.lgpd_requests;
create policy lgpd_requests_admin_write on public.lgpd_requests
  for update using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists lgpd_requests_admin_insert on public.lgpd_requests;
create policy lgpd_requests_admin_insert on public.lgpd_requests
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists lgpd_requests_admin_delete on public.lgpd_requests;
create policy lgpd_requests_admin_delete on public.lgpd_requests
  for delete using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists merge_queue_manager_write on public.merge_queue;
create policy merge_queue_manager_write on public.merge_queue
  for update using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists merge_queue_manager_insert on public.merge_queue;
create policy merge_queue_manager_insert on public.merge_queue
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists merge_queue_manager_delete on public.merge_queue;
create policy merge_queue_manager_delete on public.merge_queue
  for delete using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );
