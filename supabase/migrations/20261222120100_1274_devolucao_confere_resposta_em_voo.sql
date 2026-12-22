-- manifest: **A devolução ao automático não passa por cima de quem está respondendo, e mexe só na própria marca.** `fn_conversa_devolver_se_parada` (só `service_role`) faz a devolução por prazo vencido numa transação: trava a conversa, reconfere dono, status e relógios, procura em `messages` uma fala da equipe ainda não carimbada (o envio grava a linha antes do canal) e só então solta o dono e devolve à IA. `fn_conversa_marcar_retomada` grava a marca `ia_retomada` antes de a trava do contato sair, para o turno antigo não falar no intervalo. `fn_conversa_gravar_chave_do_metadata` troca uma chave (`ia_retomada`, `handoff_tecnico`, `resposta_sem_texto`) só se ela ainda vale o que foi lido, em vez de regravar o `metadata` inteiro. As duas últimas são security invoker: com sessão, a RLS de `conversations` decide. Índice parcial `idx_messages_outbound_queued` para o aviso de mensagem parada na fila. Espelho no apêndice do `supabase/baseline.sql`.
-- Cria função: no baseline entra ANTES da VARREDURA anon.

-- ── 1. O portão da espera esquecida ───────────────────────────────────────
-- `lib/cron/piso-ocioso.ts` passa a perguntar por `queued` a cada batida, e o índice
-- de status só cobre `sending` e `failed`.
create index if not exists idx_messages_outbound_queued
  on public.messages (created_at)
  where direction = 'outbound' and status = 'queued';

-- ── 2. A marca da devolução, antes de a trava do contato sair ─────────────
-- `devolverAtendimentoAoAgente` solta `force_human` e só depois grava a marca. O turno
-- antigo que ainda rodava via o contato solto e a conversa sem marca, e falava. A marca
-- passa a ser a PRIMEIRA escrita, com o relógio do banco. Devolve a marca gravada e a
-- anterior, para quem chama repor se a devolução não acontecer. Security invoker: com
-- sessão, é a RLS de `conversations` que decide; fora dela, null.
create or replace function public.fn_conversa_marcar_retomada(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_por text
) returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_anterior jsonb;
  v_marca jsonb;
begin
  if p_por is null or p_por not in ('pessoa', 'automatica') then
    return null;
  end if;
  select metadata -> 'ia_retomada' into v_anterior
    from public.conversations
   where id = p_conversation_id and organization_id = p_organization_id
     for no key update;
  if not found then
    return null;
  end if;
  v_marca := jsonb_build_object('em', now(), 'por', p_por);
  update public.conversations
     set metadata = (case when jsonb_typeof(metadata) = 'object' then metadata else '{}'::jsonb end)
                    || jsonb_build_object('ia_retomada', v_marca)
   where id = p_conversation_id and organization_id = p_organization_id;
  if not found then
    return null;
  end if;
  return jsonb_build_object('marca', v_marca, 'anterior', v_anterior);
end;
$$;
revoke execute on function public.fn_conversa_marcar_retomada(uuid, uuid, text) from public, anon;
grant execute on function public.fn_conversa_marcar_retomada(uuid, uuid, text) to authenticated, service_role;

-- ── 3. Uma chave do metadata, e só ela ────────────────────────────────────
-- Troca a chave só se ela ainda vale `p_atual` (null = ausente): quem leu antes não
-- desfaz o que outro gravou no meio, nem nas outras chaves nem nesta. `p_valor` null
-- remove a chave. Lista fechada, e a RLS decide para quem tem sessão.
create or replace function public.fn_conversa_gravar_chave_do_metadata(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_chave text,
  p_valor jsonb default null,
  p_atual jsonb default null
) returns boolean
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if p_chave is null or p_chave not in ('ia_retomada', 'handoff_tecnico', 'resposta_sem_texto') then
    return false;
  end if;
  update public.conversations
     set metadata = case
           when p_valor is null then coalesce(metadata, '{}'::jsonb) - p_chave
           else (case when jsonb_typeof(metadata) = 'object' then metadata else '{}'::jsonb end)
                || jsonb_build_object(p_chave, p_valor)
         end
   where id = p_conversation_id
     and organization_id = p_organization_id
     and (metadata -> p_chave) is not distinct from p_atual;
  return found;
end;
$$;
revoke execute on function public.fn_conversa_gravar_chave_do_metadata(uuid, uuid, text, jsonb, jsonb) from public, anon;
grant execute on function public.fn_conversa_gravar_chave_do_metadata(uuid, uuid, text, jsonb, jsonb)
  to authenticated, service_role;

-- ── 4. A devolução por prazo vencido, numa transação só ───────────────────
-- O envio pela tela grava a mensagem ANTES de chamar o canal e só depois carimba
-- `last_outbound_at`; o eco do celular faz o mesmo. Nesse intervalo o cron
-- `handoff-devolucao` via a conversa parada e a entregava à IA por cima de quem estava
-- respondendo. Aqui a linha é travada, os relógios e `messages` são reconferidos, e o
-- dono só sai junto com a devolução. `false` = a conversa mudou depois da varredura.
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

notify pgrst, 'reload schema';
