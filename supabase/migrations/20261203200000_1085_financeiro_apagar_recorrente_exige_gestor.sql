-- manifest: Apagar lançamento recorrente (`recurring_entries`) passa a exigir o mesmo papel de criar e editar (manager, ou admin de plataforma com scope full): a policy `tenant_isolation_recurring_entries_write` (`for all`, USING só de membro) deixava um viewer apagar o molde pelo PostgREST, porque o DELETE só avalia o USING. Vira insert/update/delete por operação. As outras quatro tabelas do caixa não mudam: no fork a régua da 0923 já é igual ou mais estreita que a do oficial (9617). Prova em `tests/invariants/financeiro-apagar-exige-o-papel-da-escrita.test.ts`.
-- 1085 — Apagar no financeiro exige o mesmo papel da escrita (porte do item 21 do oficial 1.132, 9617).
--
-- O defeito. `recurring_entries` (o molde do lançamento que se repete) tinha o par `_read`/`_write`
-- da 0533: `_write` é `for all`, com a régua de papel (manager) só no WITH CHECK. O DELETE não avalia
-- WITH CHECK, só o USING, e o USING era "ser membro da organização": um viewer apagava o molde direto
-- pelo PostgREST. Policies permissivas somam por OR, então acrescentar uma `_delete` ao lado do
-- `for all` não restringiria nada: o `for all` sai e vira uma policy por operação.
--
-- O que NÃO muda, e por quê (diferença deliberada em relação à 9617 do oficial):
--   financial_entries: a `_delete` do fork (0923) já exige agent E lançamento manual ainda não pago;
--     a do oficial apagaria lançamento pago. Fica a do fork.
--   financial_accounts, payment_methods, account_plans: no fork não há policy de DELETE (0923), então
--     ninguém apaga pelo PostgREST, e nenhuma rota apaga essas linhas (inativa-se). A 9617 abriria o
--     DELETE para manager, o sentido oposto do conserto. Fica sem DELETE.
--
-- Tabela do núcleo no fork (criada no baseline, não pela provisionadora do financeiro), e nenhuma
-- provisionadora recria policy nela. A leitura (`_read`) não muda.
-- Idempotente: drop if exists e create num DO só (troca atômica: o update.sh roda em autocommit, e um
-- create que falhasse depois do drop deixaria a tabela sem a régua). lock_timeout curto.
-- Espelho: bloco idêntico no apêndice do `supabase/baseline.sql`, depois do bloco da 1084.

do $hb_1085$
begin
 perform set_config('lock_timeout','3s',true);
 drop policy if exists tenant_isolation_recurring_entries_write on public.recurring_entries;
 drop policy if exists tenant_isolation_recurring_entries_insert on public.recurring_entries;
 create policy tenant_isolation_recurring_entries_insert on public.recurring_entries
   for insert with check (
     public.fn_is_platform_admin_full()
     or (organization_id in (select public.fn_user_org_ids())
         and public.fn_role_at_least(organization_id, 'manager'))
   );
 drop policy if exists tenant_isolation_recurring_entries_update on public.recurring_entries;
 create policy tenant_isolation_recurring_entries_update on public.recurring_entries
   for update using (
     public.fn_is_platform_admin_full()
     or (organization_id in (select public.fn_user_org_ids())
         and public.fn_role_at_least(organization_id, 'manager'))
   ) with check (
     public.fn_is_platform_admin_full()
     or (organization_id in (select public.fn_user_org_ids())
         and public.fn_role_at_least(organization_id, 'manager'))
   );
 drop policy if exists tenant_isolation_recurring_entries_delete on public.recurring_entries;
 create policy tenant_isolation_recurring_entries_delete on public.recurring_entries
   for delete using (
     public.fn_is_platform_admin_full()
     or (organization_id in (select public.fn_user_org_ids())
         and public.fn_role_at_least(organization_id, 'manager'))
   );
end
$hb_1085$;
