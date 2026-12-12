-- Oficial #4420 (migration 9347): a mensagem nova do cliente acorda a conversa sem dono.
-- manifest: gatilho trg_routing_nova_mensagem_do_cliente (after insert on messages, só entrada do cliente, sem reação nem histórico importado) pede roteamento pela porta única fn_request_channel_routing quando a conversa está sem dono, não é grupo e a distribuição automática vale; sem isso, depois do teto de tentativas a conversa não voltava quando o cliente escrevia de novo.
-- Idempotente: create or replace, drop trigger if exists e create trigger. Grupos nunca acordam roteamento. O mesmo bloco está no apêndice de supabase/baseline.sql.

create or replace function public.fn_pedir_roteamento_na_mensagem()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c record;
  v_modo text;
  v_destino uuid;
begin
  -- SECURITY DEFINER é o que permite o INSERT em `event_log` acontecer também
  -- quando quem grava a mensagem é um membro da organização pela API: um
  -- gatilho com os privilégios do invocador faria o INSERT da mensagem falhar
  -- na RLS do barramento, e a mensagem se perderia por causa do aviso.
  select organization_id,id,channel_session_id into c from public.conversations
   where organization_id=new.organization_id and id=new.conversation_id
     and assigned_to_user_id is null and is_group=false
     and status in('open','pending','claimed','ai_handling');
  if not found then return null; end if;

  -- A DISTRIBUIÇÃO AUTOMÁTICA VALE PARA ESTA CONVERSA? A mesma régua do worker
  -- (`resolverRoteamentoPorNumero`): o destino padrão do número entrega em
  -- qualquer modo; sem ele, vale o modo do número e, se o número não tem modo
  -- próprio, o da ORGANIZAÇÃO — cujo padrão é manual. Fora do rodízio e da
  -- menor carga o worker fecharia o pedido sem entregar, então ele não nasce.
  -- Condição nova de "não pedir" (por exemplo, uma opção do número) entra AQUI.
  select p.distribution_mode,p.default_assignee_user_id into v_modo,v_destino
    from public.channel_routing_policies p
   where p.organization_id=c.organization_id and p.channel_session_id=c.channel_session_id;
  if v_destino is null then
    if v_modo is null then
      select o.settings->'routing'->>'mode' into v_modo from public.organizations o where o.id=c.organization_id;
    end if;
    if coalesce(v_modo,'manual') not in('round_robin','load') then return null; end if;
  end if;

  -- A porta única do pedido. É ela que deduplica: com pedido `pending` ou
  -- `processing` da conversa, o índice único parcial não deixa nascer outro —
  -- a mensagem só traz `next_attempt_at` do pendente para agora.
  perform public.fn_request_channel_routing(c.organization_id,c.id);
  return null;
end;
$$;
revoke all on function public.fn_pedir_roteamento_na_mensagem() from public,anon,authenticated;

drop trigger if exists trg_routing_nova_mensagem_do_cliente on public.messages;
create trigger trg_routing_nova_mensagem_do_cliente
  after insert on public.messages
  for each row
  when (new.direction='inbound'
        and new.type <> 'reaction'
        and coalesce(new.metadata->>'historico_importado','') <> 'true')
  execute function public.fn_pedir_roteamento_na_mensagem();

do $f$ begin perform public.fn_aplicar_travas_de_suporte(); end $f$;
