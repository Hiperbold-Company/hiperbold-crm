-- Revisão do lote 1 (oficial #5684, migration 1232): os gatilhos da distribuição sem mensagem nova ganham teto e respeitam contato e IA.
-- manifest: fn_pedir_roteamento_das_sem_dono (vaga liberada ao fechar) passa a pedir no máximo para as 50 conversas sem dono que esperam há mais tempo, pula contato pessoal e fornecedor e conversa que a IA atende; fn_pedir_roteamento_da_conversa (passagem e gatilhos de caso) também não tira da IA a conversa que ela atende. Antes o laço varria TODAS as sem dono do número dentro da transação de quem fecha a conversa.
-- Idempotente: create or replace. Funções com search_path = public, pg_temp e revoke das duas origens de execute. O mesmo bloco está no apêndice de supabase/baseline.sql, antes da varredura da 1008.
--
-- ─── IA atendendo ─────────────────────────────────────────────────────────
-- A conversa está com a IA quando o automático NÃO está calado
-- (`bot_silenced_until` nulo ou vencido) e há sinal de que a IA a conduz:
-- `assignee_kind = 'ai'`, a marca da devolução ao automático
-- (`metadata.ia_retomada`, `lib/routing/retomada-da-ia.ts`) ou o status
-- `ai_handling`. A passagem para humano (`performHumanHandoff`) cala o
-- automático antes de pedir distribuição, então continua pedindo.
--
-- ─── Contato que não distribui ───────────────────────────────────────────
-- A mesma régua do routing-worker (`lib/routing/worker.ts`): `contacts.is_personal`
-- (spec 21) e `contacts.contact_type = 'fornecedor'` (#3937). O worker já pularia
-- o pedido; não criá-lo poupa a transação de quem fecha a conversa.

create or replace function public.fn_ia_atende_a_conversa(c public.conversations)
returns boolean language sql stable set search_path = public, pg_temp as $$
  -- coalesce: `assignee_kind` nulo faria a expressão inteira nula, e `not null`
  -- tiraria a conversa da vaga sem ninguém ver.
  select coalesce(
    (c.bot_silenced_until is null or c.bot_silenced_until <= now())
    and (c.assignee_kind is not distinct from 'ai'
         or coalesce(c.metadata, '{}'::jsonb) ? 'ia_retomada'
         or c.status = 'ai_handling'),
    false);
$$;
revoke all on function public.fn_ia_atende_a_conversa(public.conversations) from public, anon, authenticated;
grant execute on function public.fn_ia_atende_a_conversa(public.conversations) to service_role;

create or replace function public.fn_pedir_roteamento_da_conversa(p_org uuid,p_conversation uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.conversations;
begin
  select * into c from public.conversations where organization_id=p_org and id=p_conversation;
  if not found then return false; end if;
  if c.assigned_to_user_id is not null or c.is_group
     or c.status not in('open','pending','claimed','ai_handling') then return false; end if;
  -- A IA atende: o caso aberto por ela não tira a conversa dela (revisão do lote 1).
  if public.fn_ia_atende_a_conversa(c) then return false; end if;
  if not public.fn_roteamento_automatico_vale(c.organization_id,c.channel_session_id) then return false; end if;
  perform public.fn_request_channel_routing(c.organization_id,c.id);
  return true;
end;
$$;
revoke all on function public.fn_pedir_roteamento_da_conversa(uuid,uuid) from public,anon,authenticated;
grant execute on function public.fn_pedir_roteamento_da_conversa(uuid,uuid) to service_role;

create or replace function public.fn_pedir_roteamento_das_sem_dono(p_org uuid,p_channel_session uuid)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; pedidos integer := 0;
begin
  if not public.fn_roteamento_automatico_vale(p_org,p_channel_session) then return 0; end if;
  -- Teto: roda dentro da transação de quem fecha a conversa. As 50 que esperam
  -- há mais tempo bastam: cada atribuição ocupa uma vaga, e a próxima vaga
  -- liberada (ou o ramo lento do worker) alcança as demais.
  for r in select c.id from public.conversations c
             join public.contacts k on k.organization_id=c.organization_id and k.id=c.contact_id
            where c.organization_id=p_org and c.channel_session_id=p_channel_session
              and c.assigned_to_user_id is null and c.is_group=false
              and c.status in('open','pending','claimed','ai_handling')
              and k.is_personal is not true
              and k.contact_type is distinct from 'fornecedor'
              and not public.fn_ia_atende_a_conversa(c)
            order by coalesce(c.last_inbound_at, c.created_at) asc, c.id
            limit 50
  loop
    perform public.fn_request_channel_routing(p_org,r.id);
    pedidos := pedidos + 1;
  end loop;
  return pedidos;
end;
$$;
revoke all on function public.fn_pedir_roteamento_das_sem_dono(uuid,uuid) from public,anon,authenticated;
