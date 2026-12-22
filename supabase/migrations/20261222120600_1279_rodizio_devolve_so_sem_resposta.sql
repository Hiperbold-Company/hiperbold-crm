-- manifest: **A devolução ao rodízio solta o dono só se ninguém respondeu, e grava só a marca dela.** `fn_conversation_return_to_routing` confere sob o lock o dono, a entrega e a ausência de resposta humana (reação, aviso de sistema, histórico importado e saudação automática não contam; envio em nome de uma pessoa conta), libera e grava a chave `devolucao_ao_rodizio` na mesma transação. Só service_role. Idempotente; espelho no apêndice do baseline.

create or replace function public.fn_conversation_release_if_unanswered(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_expected_assignee uuid,
  p_entregue_em timestamptz
) returns boolean
language plpgsql
set search_path = public
as $$
begin
  -- A MESMA entrega: o dono lido e nenhuma atribuição depois dela.
  perform 1
    from public.conversations
   where id = p_conversation_id
     and organization_id = p_organization_id
     and assigned_to_user_id is not distinct from p_expected_assignee
     and coalesce(assigned_at, '-infinity') <= p_entregue_em
   for no key update;
  if not found then
    return false;
  end if;

  -- Resposta humana: fala de saída da equipe ou em nome de uma pessoa. Reação,
  -- aviso de sistema, histórico importado e a saudação automática do app (1272)
  -- não são alguém respondendo.
  if exists (
    select 1
      from public.messages
     where organization_id = p_organization_id
       and conversation_id = p_conversation_id
       and direction = 'outbound'
       and (sent_via in ('user', 'crm', 'external_device') or sent_on_behalf_of_user_id is not null)
       and type not in ('reaction', 'system')
       and coalesce(metadata ->> 'historico_importado', '') <> 'true'
       and coalesce(metadata ->> 'resposta_automatica_do_app', '') <> 'true'
       and created_at > p_entregue_em
  ) then
    return false;
  end if;

  return exists (
    select 1
      from public.fn_conversation_assign(
        p_organization_id, p_conversation_id, null, 'release', p_expected_assignee, true)
  );
end;
$$;

revoke execute on function public.fn_conversation_release_if_unanswered(uuid, uuid, uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.fn_conversation_release_if_unanswered(uuid, uuid, uuid, timestamptz)
  to service_role;

-- A marca nasce na transação que solta o dono, e só a chave desta regra é
-- gravada: o resto de `metadata` é de outros módulos.
create or replace function public.fn_conversation_return_to_routing(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_expected_assignee uuid,
  p_entregue_em timestamptz,
  p_marca jsonb
) returns boolean
language plpgsql
set search_path = public
as $$
begin
  if not public.fn_conversation_release_if_unanswered(
    p_organization_id, p_conversation_id, p_expected_assignee, p_entregue_em) then
    return false;
  end if;

  update public.conversations
     set metadata = case when jsonb_typeof(metadata) = 'object' then metadata else '{}'::jsonb end
                    || jsonb_build_object('devolucao_ao_rodizio', p_marca)
   where id = p_conversation_id
     and organization_id = p_organization_id;
  return true;
end;
$$;

revoke execute on function public.fn_conversation_return_to_routing(uuid, uuid, uuid, timestamptz, jsonb)
  from public, anon, authenticated;
grant execute on function public.fn_conversation_return_to_routing(uuid, uuid, uuid, timestamptz, jsonb)
  to service_role;

notify pgrst, 'reload schema';
