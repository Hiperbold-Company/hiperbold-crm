-- manifest: **A devolução ao automático deixa de regravar o `metadata` inteiro da conversa (D-250).** `devolverAtendimentoAoAgente` lia `conversations.metadata` no começo e, várias chamadas depois, gravava o objeto lido com a marca `ia_retomada` por cima; uma passagem para humano que mudasse no meio as chaves de episódio ou de aviso (`aviso_handoff_episodio`, `aviso_handoff_solicitado`, `handoff_tecnico`) era revertida, e o aviso de transferência podia sair de novo. `fn_conversa_devolvida_ao_agente` faz a escrita da devolução inteira (silêncio, passagem, dono `ai`, status) e mescla no banco só a chave `ia_retomada` (`metadata || jsonb_build_object(...)`), com os mesmos guardas de antes (sem dono; relógio do cron quando pedido). A marca é montada na função (`em` = `now()`, `por` em `pessoa|automatica`) e `p_status` só aceita o que a devolução produz. Security definer: com sessão, exige `agent`+, MFA provado, escrita de suporte liberada e a conversa visível pela régua de escrita (`fn_can_view_conversation`, sem o ramo de participante); devolve o id como recibo, ou null (fora da régua também, como o UPDATE sob RLS fazia). Só `authenticated` e `service_role`. Espelho no apêndice do `supabase/baseline.sql`.
-- Cria função: entra ANTES da VARREDURA anon.

create or replace function public.fn_conversa_devolvida_ao_agente(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_status text,
  p_por text,
  p_sem_sinal_humano_desde timestamptz default null
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  -- Valores fechados: o status que `proximoStatus` (lib/escalacao/retomada.ts)
  -- produz e quem devolveu (`QuemDevolveu`, lib/routing/retomada-da-ia.ts).
  -- Fora deles, nenhuma linha.
  if p_status is null or p_status not in ('ai_handling', 'resolved', 'closed', 'archived') then
    return null;
  end if;
  if p_por is null or p_por not in ('pessoa', 'automatica') then
    return null;
  end if;

  -- Com sessão: a régua de ESCRITA da conversa. Membro `agent`+ da organização,
  -- MFA provado e escrita de suporte liberada (padrão de `fn_reply_action`), e a
  -- conversa visível por `fn_can_view_conversation` — sem o ramo de participante,
  -- porque a policy `conversation_participant_read_is_not_control_update` nega
  -- UPDATE a quem só foi convidado. Sem sessão (service key) nada disto se aplica.
  -- Fora da régua a resposta é "nenhuma linha" (null), e não erro: é o que o
  -- UPDATE pela sessão devolvia sob a RLS, e é a ausência de detalhe que separa a
  -- corrida do defeito em quem chama.
  if auth.uid() is not null
     and (not public.fn_role_at_least(p_organization_id, 'agent')
          or not public.fn_session_mfa_proven()
          or not public.fn_support_write_allowed(p_organization_id)) then
    return null;
  end if;

  if auth.uid() is not null
     and not exists (
       select 1 from public.conversations c
        where c.organization_id = p_organization_id
          and c.id = p_conversation_id
          and public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id)) then
    return null;
  end if;

  -- Só a chave da retomada entra no jsonb, montada aqui com o relógio do banco;
  -- as outras ficam como estão NO MOMENTO DA ESCRITA, e não como estavam quando
  -- a aplicação leu a conversa.
  update public.conversations
     set bot_silenced_until = null,
         metadata = (case when jsonb_typeof(metadata) = 'object' then metadata else '{}'::jsonb end)
                    || jsonb_build_object('ia_retomada', jsonb_build_object('em', now(), 'por', p_por)),
         last_handoff_at = null,
         last_handoff_reason = null,
         assignee_kind = 'ai',
         status = p_status,
         status_changed_at = now()
   where id = p_conversation_id
     and organization_id = p_organization_id
     and assigned_to_user_id is null
     and (p_sem_sinal_humano_desde is null
          or (coalesce(last_handoff_at, '-infinity') <= p_sem_sinal_humano_desde
              and coalesce(assigned_at, '-infinity') <= p_sem_sinal_humano_desde
              and coalesce(last_outbound_at, '-infinity') <= p_sem_sinal_humano_desde))
  returning id into v_id;

  return v_id;
end;
$$;

-- A assinatura com `p_marca jsonb` existiu só na branch deste PR; derrubá-la
-- deixa a reaplicação idempotente num banco que chegou a recebê-la.
drop function if exists public.fn_conversa_devolvida_ao_agente(uuid, uuid, text, jsonb, timestamptz);

revoke execute on function public.fn_conversa_devolvida_ao_agente(uuid, uuid, text, text, timestamptz)
  from public, anon;
grant execute on function public.fn_conversa_devolvida_ao_agente(uuid, uuid, text, text, timestamptz)
  to authenticated, service_role;

notify pgrst, 'reload schema';
