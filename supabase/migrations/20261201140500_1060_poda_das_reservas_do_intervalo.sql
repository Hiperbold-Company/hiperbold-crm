-- manifest: **As reservas do intervalo por contato ganham prazo (31 dias).** `automation_rule_contact_window_claims` (1059) recebia uma linha por contato e janela e nada a apagava. `fn_podar_reservas_do_intervalo(p_retencao_dias, p_limite)` (security definer, só service_role) apaga em lote a reserva com `created_at` mais velho que o prazo, com piso de 31 dias NO CORPO (o intervalo máximo da regra é 720 h = 30 dias, então reserva mais velha já não barra ninguém), sem seletor de linha, e o cron `data-retention` a chama no mesmo laço das irmãs. Índice em `created_at` para o corte global por idade. Idempotente.
-- 1060, poda das reservas do intervalo por contato (regras automáticas).
--
-- O defeito. A 1059 grava uma reserva por (regra, contato, janela) e a janela só importa enquanto dura:
-- o intervalo máximo é de 720 horas. Depois disso a linha não barra mais ninguém, mas ficava para sempre.
--
-- A correção. `fn_podar_reservas_do_intervalo`, no molde das podas da 0587 e da 1009: apaga em lote a
-- reserva mais velha que o prazo e devolve a contagem. O piso de 31 dias mora no CORPO. Os nomes dos
-- parâmetros são os das irmãs (o cron chama todas pelo mesmo laço e o PostgREST resolve por nome).
-- Sem seletor de linha: só alcança a ponta mais velha que o piso.

create index if not exists idx_automation_rule_contact_window_claims_created_at
  on public.automation_rule_contact_window_claims (created_at);

create or replace function public.fn_podar_reservas_do_intervalo(
  p_retencao_dias int default null,
  p_limite int default 1000
) returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  -- 31 = padrão e piso (RETENCAO_RESERVAS_DO_INTERVALO_DIAS).
  v_dias int := greatest(coalesce(p_retencao_dias, 31), 31);
  v_limite int := least(greatest(coalesce(p_limite, 1000), 1), 10000);
  v_corte timestamptz := now() - make_interval(days => v_dias);
  v_apagadas int;
begin
  -- O corte fica no `where` antes do `limit` (a lição da 0167).
  with vencidos as (
    select c.id from public.automation_rule_contact_window_claims c
     where c.created_at < v_corte
     order by c.created_at limit v_limite
  )
  delete from public.automation_rule_contact_window_claims c using vencidos v where c.id = v.id;
  get diagnostics v_apagadas = row_count;
  return v_apagadas;
end;
$$;
revoke execute on function public.fn_podar_reservas_do_intervalo(int,int) from public, anon, authenticated;
grant  execute on function public.fn_podar_reservas_do_intervalo(int,int) to service_role;

comment on function public.fn_podar_reservas_do_intervalo(int,int) is
  '1060: poda de automation_rule_contact_window_claims por idade (created_at), em lote, piso de 31 dias no corpo. Só service_role executa.';
