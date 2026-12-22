-- manifest: **A janela de pausa só escreve se o canal ainda estiver como a rodada leu.** `fn_definir_pausa_de_canal_condicional` trava a linha, confere o estado de agora e delega para `fn_definir_pausa_de_canal` (intacta): 1 gravou, 0 canal inexistente ou arquivado, -1 mudou desde a leitura. Só service_role. Idempotente; espelho no apêndice do baseline.

create or replace function public.fn_definir_pausa_de_canal_condicional(
  p_org uuid,
  p_canal uuid,
  p_desativado boolean,
  p_origem text,
  p_agenda uuid,
  p_disabled_esperado boolean,
  p_origem_esperada text,
  p_agenda_esperada uuid
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_metadata jsonb;
begin
  if p_disabled_esperado is null then
    raise exception 'estado esperado do canal inválido' using errcode = '22023';
  end if;

  -- Trava a linha ANTES de conferir. A leitura da rodada é uma cópia; o que
  -- vale é a linha de AGORA, e ninguém escreve nela entre a conferência e a
  -- delegação (as duas rodam na mesma transação).
  select metadata
    into v_metadata
    from public.channel_sessions
   where organization_id = p_org
     and id = p_canal
     and archived_at is null
   for no key update;

  if not found then
    return 0;
  end if;

  -- Leitura estrita, a mesma de `canalDesativado`: ausente/nulo/outro valor =
  -- ligado. Só o booleano `true` conta como desligado.
  if (coalesce(v_metadata -> 'disabled', 'false'::jsonb) = 'true'::jsonb) is distinct from p_disabled_esperado then
    return -1;
  end if;

  -- Pausado, a origem diz de QUEM é a pausa. Sem ela, a retomada de fim de
  -- janela não distingue a pausa manual feita no meio (o defeito desta issue).
  if p_disabled_esperado then
    if p_origem_esperada is not null
       and (v_metadata ->> 'disabled_by') is distinct from p_origem_esperada then
      return -1;
    end if;

    if p_agenda_esperada is not null
       and (v_metadata ->> 'disabled_schedule_id') is distinct from p_agenda_esperada::text then
      return -1;
    end if;
  end if;

  -- O corpo e a assinatura da 0626 ficam INTACTOS: o caminho manual continua
  -- delegando nela sem condição; aqui ela só é chamada quando o estado confere.
  return public.fn_definir_pausa_de_canal(p_org, p_canal, p_desativado, p_origem, p_agenda);
end;
$$;

revoke execute on function public.fn_definir_pausa_de_canal_condicional(uuid, uuid, boolean, text, uuid, boolean, text, uuid)
  from public, anon, authenticated;
grant execute on function public.fn_definir_pausa_de_canal_condicional(uuid, uuid, boolean, text, uuid, boolean, text, uuid)
  to service_role;

notify pgrst, 'reload schema';
