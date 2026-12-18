-- manifest: **A devolução ao automático deixa de regravar o `metadata` inteiro da conversa (D-250).** `devolverAtendimentoAoAgente` lia `conversations.metadata` no começo e, várias chamadas depois, gravava o objeto lido com a marca `ia_retomada` por cima; uma passagem para humano que mudasse no meio as chaves de episódio ou de aviso (`aviso_handoff_episodio`, `aviso_handoff_solicitado`, `handoff_tecnico`) era revertida, e o aviso de transferência podia sair de novo. `fn_conversa_devolvida_ao_agente` faz a escrita da devolução inteira (silêncio, passagem, dono `ai`, status) e mescla no banco só a chave `ia_retomada` (`metadata || jsonb_build_object(...)`), com os mesmos guardas de antes (sem dono; relógio do cron quando pedido). Security definer: com sessão, exige `agent`+ e a conversa visível (régua da 1078, a mesma de `fn_passagem_devolvida`); devolve o id como recibo, ou null (fora da régua também, como o UPDATE sob RLS fazia). Só `authenticated` e `service_role`. Espelho no apêndice do `supabase/baseline.sql`.
-- Cria função: entra ANTES da VARREDURA anon.

create or replace function public.fn_conversa_devolvida_ao_agente(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_status text,
  p_marca jsonb,
  p_sem_sinal_humano_desde timestamptz default null
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  -- A régua de `fn_passagem_devolvida`, chamada pelo MESMO escritor logo
  -- depois: com sessão, membro `agent`+ da organização e conversa visível. Sem
  -- sessão (service key) a checagem não se aplica. Fora da régua a resposta é
  -- "nenhuma linha" (null), e não erro: é o que o UPDATE pela sessão devolvia
  -- sob a RLS, e é a ausência de detalhe que separa a corrida do defeito em
  -- quem chama (`lib/escalacao/retomada.ts`).
  if auth.uid() is not null
     and not public.fn_role_at_least(p_organization_id, 'agent') then
    return null;
  end if;

  if auth.uid() is not null
     and not exists (
       select 1 from public.conversations c
        where c.organization_id = p_organization_id
          and c.id = p_conversation_id
          and (public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id)
               or exists (
                    select 1 from public.conversation_participants cp
                     where cp.conversation_id = c.id
                       and cp.organization_id = c.organization_id
                       and cp.user_id = auth.uid()
                       and cp.left_at is null
                       and not exists (
                         select 1 from public.contacts pc
                          where pc.id = c.contact_id
                            and pc.organization_id = c.organization_id
                            and pc.is_personal)))) then
    return null;
  end if;

  if p_marca is null or jsonb_typeof(p_marca) <> 'object' then
    raise exception 'marca_invalida'
      using errcode = '22023',
            hint = 'p_marca é o objeto { em, por } de lib/routing/retomada-da-ia.ts';
  end if;

  -- Só a chave da retomada entra no jsonb; as outras ficam como estão NO
  -- MOMENTO DA ESCRITA, e não como estavam quando a aplicação leu a conversa.
  update public.conversations
     set bot_silenced_until = null,
         metadata = (case when jsonb_typeof(metadata) = 'object' then metadata else '{}'::jsonb end)
                    || jsonb_build_object('ia_retomada', p_marca),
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

revoke execute on function public.fn_conversa_devolvida_ao_agente(uuid, uuid, text, jsonb, timestamptz)
  from public, anon;
grant execute on function public.fn_conversa_devolvida_ao_agente(uuid, uuid, text, jsonb, timestamptz)
  to authenticated, service_role;

notify pgrst, 'reload schema';
