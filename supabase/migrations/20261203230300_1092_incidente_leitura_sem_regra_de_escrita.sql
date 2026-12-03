-- manifest: Porte da 9621 do oficial (#5422, fatia 8): a leitura de incidents deixa de pagar a regra de ESCRITA. A policy de escrita era `for all`, que vale também para SELECT; somada por OR à de leitura, o helper de escrita (security definer, uma chamada por linha) entrava em toda leitura. A MESMA expressão vira três policies (`_insert` com o WITH CHECK, `_write` como UPDATE com USING e WITH CHECK, `_delete` com o USING); o nome `_write` fica no UPDATE, que é o que as cercas conferem. Escrita contida na leitura, então o alcance não muda. `nuvemshop_products` fica de fora (o fork tem outro desenho de policy nela). Gate: `tests/invariants/loja-e-incidente-leitura-nao-avalia-a-regra-de-escrita.test.ts`.
-- 1092: a leitura de incidente não avalia a regra de escrita (porte da 9621 do oficial, fork Hiperbold).
--
-- Conferido antes do porte: as policies destas tabelas no baseline do fork (última definição) são
-- iguais às que o oficial tinha antes da 9621. Idempotente: `drop policy if exists` antes de cada
-- `create policy`. Espelho: bloco `(migration 1092)` no apêndice do `supabase/baseline.sql`.

drop policy if exists incidents_admin_write on public.incidents;
create policy incidents_admin_write on public.incidents
  for update using (
    public.fn_is_platform_admin_full()
  ) with check (
    public.fn_is_platform_admin_full()
  );

drop policy if exists incidents_admin_insert on public.incidents;
create policy incidents_admin_insert on public.incidents
  for insert with check (
    public.fn_is_platform_admin_full()
  );

drop policy if exists incidents_admin_delete on public.incidents;
create policy incidents_admin_delete on public.incidents
  for delete using (
    public.fn_is_platform_admin_full()
  );
