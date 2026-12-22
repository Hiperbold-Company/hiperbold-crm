-- manifest: o aviso de agenda parada passa a dizer QUAL agenda e DESDE QUANDO (oficial #6764): `fn_agenda_ocupacao_google_do_dono` devolve também `connection_id`, `connection_provider` e `connection_last_sync_at`.
--
-- 1291: O tipo de retorno muda (cinco para oito colunas), e `create or replace` não muda tipo de retorno: por
-- isso drop + create, com os mesmos grants depois. No baseline a definição antiga também ganhou um drop
-- antes, para o update.sh reaplicar o arquivo sem erro.
--
-- Guardas, filtro e linhas devolvidas não mudam. Continua sem título do evento e sem o e-mail da conta.
-- O app anterior ignora as colunas a mais. Desfazer: drop + a definição da 0260.
-- Prova: tests/invariants/agenda-ocupacao-google-do-dono.test.ts.

drop function if exists public.fn_agenda_ocupacao_google_do_dono(uuid, uuid, timestamptz, timestamptz);

create function public.fn_agenda_ocupacao_google_do_dono(
  p_org uuid,
  p_owner uuid,
  p_de timestamptz,
  p_ate timestamptz
)
returns table (
  starts_at timestamptz,
  ends_at timestamptz,
  transparency text,
  status text,
  connection_status text,
  connection_id uuid,
  connection_provider text,
  connection_last_sync_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select e.starts_at, e.ends_at, e.transparency, e.status, c.status,
         c.id, c.provider, c.last_sync_at
    from public.calendar_selected_external_events e
    join public.calendar_connections c
      on c.organization_id = e.organization_id
     and c.id = e.connection_id
   where (auth.uid() is null
          or p_org in (select public.fn_user_org_ids())
          or public.fn_is_platform_admin())
     and e.organization_id = p_org
     and c.user_id = p_owner
     -- Cruzamento ESTRITO, a régua de `colide`: encostar não é ocupar.
     and e.starts_at < p_ate
     and e.ends_at > p_de;
$$;

revoke execute on function public.fn_agenda_ocupacao_google_do_dono(uuid, uuid, timestamptz, timestamptz) from public, anon;
grant  execute on function public.fn_agenda_ocupacao_google_do_dono(uuid, uuid, timestamptz, timestamptz) to authenticated, service_role;

notify pgrst, 'reload schema';
