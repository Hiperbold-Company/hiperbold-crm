-- manifest: **Pausar a IA passa a ter horário próprio (`conversations.bot_paused_at`).** A pausa gravava só o silêncio sem prazo: na devolução automática por prazo, uma conversa já parada há mais tempo que o prazo voltava para a IA na rodada seguinte, e a resposta da IA que esperava a conexão voltar saía depois da pausa. O gatilho carimba com o relógio do banco e limpa a coluna quando o silêncio é apagado; `fn_conversa_devolver_se_parada` e `fn_conversation_release_if_unanswered` passam a contar a pausa como sinal humano. Espelho no apêndice do `supabase/baseline.sql`.
--
-- `last_handoff_at` não serve para isto: ele separa a passagem feita pela IA da pausa feita por
-- uma pessoa, e soltar a conversa só apaga o silêncio quando ele é nulo.
-- Pausas anteriores ficam sem horário e seguem como antes. Idempotente.
-- Cria função: no baseline entra ANTES da VARREDURA anon.

set lock_timeout = '3s';
alter table public.conversations add column if not exists bot_paused_at timestamptz;
comment on column public.conversations.bot_paused_at is
  'Quando uma pessoa pausou a IA nesta conversa. Relógio do banco; some quando o silêncio some.';

-- O nome vem depois de trg_service_stamp_status, que também apaga o silêncio: os gatilhos
-- BEFORE rodam em ordem alfabética, e este precisa ver o valor final.
create or replace function public.fn_conversa_carimba_pausa_da_ia()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.bot_silenced_until is null then
    new.bot_paused_at := null;
  elsif new.bot_paused_at is not null and new.bot_paused_at is distinct from old.bot_paused_at then
    new.bot_paused_at := now();
  end if;
  return new;
end;
$$;
revoke execute on function public.fn_conversa_carimba_pausa_da_ia() from public, anon, authenticated;

drop trigger if exists trg_zz_conversa_carimba_pausa_da_ia on public.conversations;
create trigger trg_zz_conversa_carimba_pausa_da_ia
  before insert or update on public.conversations
  for each row
  when (new.bot_paused_at is not null)
  execute function public.fn_conversa_carimba_pausa_da_ia();
reset lock_timeout;

-- Mesmo corpo da migration 1274, com a pausa entre os sinais humanos.
create or replace function public.fn_conversa_devolver_se_parada(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_expected_assignee uuid,
  p_sem_sinal_humano_desde timestamptz
) returns boolean
language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform 1
    from public.conversations
   where id = p_conversation_id
     and organization_id = p_organization_id
     and assigned_to_user_id is not distinct from p_expected_assignee
     and status in ('open', 'pending', 'claimed', 'ai_handling')
     and coalesce(last_handoff_at, '-infinity') <= p_sem_sinal_humano_desde
     and coalesce(assigned_at, '-infinity') <= p_sem_sinal_humano_desde
     and coalesce(bot_paused_at, '-infinity') <= p_sem_sinal_humano_desde
     and coalesce(last_outbound_at, '-infinity') <= p_sem_sinal_humano_desde
   for no key update;
  if not found then
    return false;
  end if;

  -- Fala de gente: pela tela, pelo CRM, pelo celular, ou por integração em nome de uma
  -- pessoa. Reação, aviso do canal, histórico importado e a saudação automática do app
  -- (migration 1272) não são.
  if exists (
    select 1
      from public.messages m
     where m.organization_id = p_organization_id
       and m.conversation_id = p_conversation_id
       and m.direction = 'outbound'
       and (m.sent_via in ('user', 'crm', 'external_device') or m.sent_on_behalf_of_user_id is not null)
       and m.type not in ('reaction', 'system')
       and coalesce(m.metadata ->> 'historico_importado', '') <> 'true'
       and coalesce(m.metadata ->> 'resposta_automatica_do_app', '') <> 'true'
       and m.created_at > p_sem_sinal_humano_desde
  ) then
    return false;
  end if;

  if p_expected_assignee is not null and not public.fn_conversation_release_if_idle(
       p_organization_id, p_conversation_id, p_expected_assignee, p_sem_sinal_humano_desde) then
    return false;
  end if;

  -- A escrita da devolução tem um dono só (migration 1267). A linha está travada e sem
  -- dono aqui; não devolver depois de soltar deixaria a conversa sem ninguém, então o
  -- erro desfaz a transação inteira.
  if public.fn_conversa_devolvida_ao_agente(
       p_organization_id, p_conversation_id, 'ai_handling', 'automatica') is null then
    raise exception 'devolucao_nao_gravada';
  end if;
  return true;
end;
$$;
revoke execute on function public.fn_conversa_devolver_se_parada(uuid, uuid, uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.fn_conversa_devolver_se_parada(uuid, uuid, uuid, timestamptz) to service_role;

-- Mesmo corpo da migration 1279, com a pausa entre os sinais humanos: soltar a conversa
-- apagaria o silêncio, e a pausa sumiria junto.
create or replace function public.fn_conversation_release_if_unanswered(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_expected_assignee uuid,
  p_entregue_em timestamptz
) returns boolean
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- A MESMA entrega: o dono lido e nenhuma atribuição depois dela.
  perform 1
    from public.conversations
   where id = p_conversation_id
     and organization_id = p_organization_id
     and assigned_to_user_id is not distinct from p_expected_assignee
     and coalesce(assigned_at, '-infinity') <= p_entregue_em
     -- Quem pausou a IA depois da entrega está cuidando da conversa.
     and coalesce(bot_paused_at, '-infinity') <= p_entregue_em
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

notify pgrst, 'reload schema';
