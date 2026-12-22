-- manifest: **O número refeito continua a conversa em vez de abrir outra (oficial #4062, só a metade segura).** Quando a conexão antiga foi removida (arquivada) e o MESMO telefone volta por uma conexão nova, `fn_upsert_wa_conversation` leva a conversa do cliente para a conexão nova: histórico, atendente, status e estado da IA na conversa ficam como estavam. Duas conexões vivas, telefone diferente ou desconhecido, grupo e outra empresa seguem como antes. A configuração da conexão (agente publicado, distribuição, pré-go-live) não é copiada. Mesma assinatura; nenhuma conversa é fundida nem apagada. Baseline idempotente.

-- A conversa muda de conexão só quando o número foi REFEITO: a conexão antiga está arquivada e as
-- duas declaram o MESMO telefone. Duas conexões vivas nunca se misturam (há empresa com várias, e
-- uma conversa por conexão é de propósito).
create or replace function public.fn_upsert_wa_conversation(
  p_org uuid, p_contact uuid, p_session uuid
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
  v_telefone text;
begin
  if not exists (
    select 1 from public.conversations
     where organization_id = p_org and contact_id = p_contact and channel_session_id = p_session and is_group = false
  ) then
    select public.fn_telefone_canonico(phone_number) into v_telefone
      from public.channel_sessions
     where organization_id = p_org and id = p_session and archived_at is null;
    if v_telefone is not null then
      begin
        update public.conversations c
           set channel_session_id = p_session,
               -- O endereço da thread é do provedor antigo.
               provider_conversation_id = null,
               updated_at = now()
         where c.organization_id = p_org
           and c.id = (
             select a.id
               from public.conversations a
               join public.channel_sessions s
                 on s.organization_id = a.organization_id and s.id = a.channel_session_id
              where a.organization_id = p_org
                and a.contact_id = p_contact
                and a.is_group = false
                and a.channel_session_id <> p_session
                and s.archived_at is not null
                and public.fn_telefone_canonico(s.phone_number) = v_telefone
              order by a.last_message_at desc nulls last, a.id
              limit 1
              for update of a
           )
        returning c.id into v_id;
        if v_id is not null then return v_id; end if;
      exception when unique_violation then
        -- Outra entrega criou a conversa agora mesmo: o caminho de sempre a encontra.
        null;
      end;
    end if;
  end if;

  insert into public.conversations (organization_id, contact_id, channel_session_id, channel, status, is_group, unread_count_for_assignee, metadata)
  values (p_org, p_contact, p_session, 'whatsapp', 'open', false, 0, '{}'::jsonb)
  on conflict (organization_id, contact_id, channel_session_id) where is_group = false
  do update set updated_at = now()
  returning id into v_id;
  return v_id;
end; $$;

revoke all on function public.fn_upsert_wa_conversation(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_upsert_wa_conversation(uuid, uuid, uuid) to service_role;

notify pgrst, 'reload schema';
