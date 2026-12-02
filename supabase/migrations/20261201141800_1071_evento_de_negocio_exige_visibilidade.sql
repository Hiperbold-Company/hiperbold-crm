-- manifest: **Evento de negócio pedido por login exige enxergar o negócio.** `emit_event` (e o `fn_log_event`, que delega a ele) passa a recusar com 42501 (`lead_event_not_visible`) o `lead.*` emitido por quem tem login para negócio que a pessoa não vê (`fn_can_view_lead`, a régua das policies de `crm_leads`), de outra organização, inexistente ou sem negócio identificável: numa empresa em que o atendente vê só os próprios negócios, ele disparava regra, follow-up e mensagem para o negócio de um colega. Confere `entity_id`, `payload.lead_id` e `payload.lead_ids` (o evento agregado do lote). Sem sessão (`service_role`, workers, crons) e emissão nascida de gatilho (`pg_trigger_depth() > 0`) não mudam. Prova em `tests/invariants/evento-de-negocio-exige-visibilidade.test.ts`.
-- 1071 — evento de negócio pedido por login exige enxergar o negócio.
--
-- Base do `emit_event`: a ÚLTIMA definição no fork, a da 1069 (`aviso_de_remarcacao_por_voz_reservado`).
-- Muda só: a conferência de visibilidade do negócio (e as variáveis dela), depois da regra de papel.
-- Lista de tipos reservados e regra de papel ficam iguais. `fn_log_event` delega ao `emit_event`, então
-- a conferência vale para os dois. `create or replace` de assinatura inalterada preserva os privilégios;
-- o revoke/grant é repetido como na 1069. Idempotente.

CREATE OR REPLACE FUNCTION public.emit_event(p_event_type text, p_entity_kind text, p_entity_id uuid, p_payload jsonb DEFAULT '{}'::jsonb, p_metadata jsonb DEFAULT '{}'::jsonb, p_organization_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_org_id uuid;
  v_event_id uuid;
  v_contact uuid;
  v_origin jsonb;
  v_leads uuid[] := '{}'::uuid[];
  v_lead uuid;
  v_dono uuid;
  v_achou boolean;
  v_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
begin
  -- message.received nasce somente do INSERT inbound interno. Um chamador
  -- público não pode reapresentar uma mensagem existente como evento novo.
  -- `ai.case_opened`/`ai.case_closed` entram pela mesma razão (0279): o caso é
  -- do motor, e um evento de caso forjado por login move o funil e acorda o
  -- agente em nome de uma decisão que ninguém tomou.
  -- `contact.birthday` entra pela 0551: só o cron (`contact-birthdays`, sem
  -- sessão) o emite, e a partir desta migration ele alcança a origem e manda
  -- WhatsApp de verdade — forjado por login, seria envio em nome de um
  -- aniversário que ninguém fez.
  -- `contact.phone_added` entra pela 0670, pela mesma razão do aniversário:
  -- quem o emite é o servidor (o PATCH de contatos, com a chave de serviço,
  -- depois de gravar o número), e ele alcança a origem e manda WhatsApp.
  -- `lead.date_field_due` entra pela 0743, como o aniversário: quem o emite é
  -- só o cron `lead-date-field-due` (sem sessão), e a partir dela ele alcança a
  -- origem e manda WhatsApp.
  -- `lead.stage_stale` entra pela 1058 (portada do oficial, 9206), como o gatilho de data do funil:
  -- só a varredura `lead-time-triggers` (sem sessão) o emite, e a partir dela ele alcança a origem e
  -- manda WhatsApp — forjado por login, seria envio em nome de uma etapa que ninguém parou.
  -- `voice_call.missed` entra pela 1066: só o worker de voz SIP (sem sessão) o emite, quando a
  -- ligação recebida termina tocando, e a partir dela ele alcança a origem e manda WhatsApp —
  -- forjado por login, seria envio em nome de uma ligação que ninguém fez.
  -- `appointment.voice_reschedule_notice_requested` entra pela 1069: só a ponte de voz (chave de
  -- serviço, sem sessão) o emite, depois de a ligação remarcar, e o consumidor manda WhatsApp ao
  -- contato — forjado por login, seria envio em nome de uma remarcação que ninguém fez.
  -- Revogação do turno é fato da tomada nativa, nunca um pedido do login.
  if auth.uid() is not null and p_event_type in (
    'message.received','appointment.outcome_confirmed',
    'ai.case_opened','ai.case_closed','contact.birthday','contact.phone_added',
    'lead.date_field_due','lead.stage_stale','voice_call.missed',
    'appointment.voice_reschedule_notice_requested','conversation.autonomous_turn_revoked'
  ) then
    raise exception 'reserved_message_received' using errcode='42501';
  end if;
  -- Desfecho e responsável do negócio só nascem do gatilho de `crm_leads`
  -- (`fn_emit_event_on_lead_change`), quando a linha muda de fato. Nenhum
  -- emissor do app os pede por RPC; os consumidores produzem efeito real
  -- (push, webhook de saída, conversão de anúncio).
  if auth.uid() is not null
     and p_event_type in ('lead.won','lead.lost','lead.reopened','lead.assigned')
     and coalesce(current_setting('deskcomm.desfecho_pelo_negocio', true), '') <> 'on' then
    raise exception 'reserved_message_received' using errcode='42501';
  end if;
  -- Estes campos autorizam efeitos operacionais; não são payload público.
  if auth.uid() is not null and (
    coalesce(p_payload,'{}'::jsonb) ?| array['service_origin','service_boundary']
    or coalesce(p_metadata,'{}'::jsonb) ?| array['service_origin','service_boundary']
  ) then raise exception 'reserved_service_origin' using errcode='42501'; end if;
  v_org_id := coalesce(p_organization_id, (public.fn_support_context()->>'organization_id')::uuid);
  -- Hiperbold (0927, D-129): sem fallback para a primeira organização do
  -- usuário; a organização vem explícita ou do contexto de suporte.
  if v_org_id is null then
    raise exception 'emit_event: organization_id obrigatorio';
  end if;

  if auth.uid() is not null
     and not public.fn_role_at_least(v_org_id, 'viewer') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'emit_event: caller must be an active member of the organization';
  end if;

  if not public.fn_support_write_allowed(v_org_id) then raise exception 'support_readonly' using errcode='42501'; end if;

  -- Hiperbold (0927, D-129): emitir pede agent ou acima (viewer só lê), exceto
  -- o próprio perfil.
  if auth.uid() is not null
     and not (
       public.fn_role_at_least(v_org_id, 'agent')
       or (p_event_type = 'user.profile_updated' and p_entity_id = auth.uid())
     ) then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'emit_event: caller must be an active agent or above in the organization';
  end if;

  -- Evento de NEGÓCIO pedido pelo login exige ENXERGAR o negócio (1071). O papel
  -- (acima) diz que a pessoa pode emitir na organização; não diz que ela vê aquele
  -- negócio. Numa empresa em que cada atendente vê só os próprios negócios, um agent
  -- emitia `lead.stage_changed` (ou outro `lead.*`) para o negócio de um colega e
  -- disparava regra, follow-up e mensagem para ele. A régua é `fn_can_view_lead`, a
  -- mesma das policies de `crm_leads`.
  --   * Negócio identificado por `entity_id` (kind `crm_lead`/`lead`), por
  --     `payload.lead_id` e por `payload.lead_ids` (o evento agregado do lote, que
  --     chega sem `entity_id`): todos são conferidos. Negócio de outra organização,
  --     inexistente (ids avulsos) ou fora da visão: 42501.
  --   * Nos `lead_ids` do lote, id que não existe em organização nenhuma é ignorado
  --     (o lote de exclusão emite depois de apagar); id malformado recusa.
  --   * `lead.*` sem negócio identificável vindo do login: 42501 (nenhum emissor do
  --     app faz isso).
  -- Não muda: chamada sem sessão (`service_role`, workers, crons) e a emissão que
  -- nasce de um GATILHO (`pg_trigger_depth() > 0`), que roda na sessão de quem
  -- escreveu a linha: a escrita já passou pela RLS, e recusar aqui desfaria a própria
  -- escrita (o `lead.assigned` de quem repassa o negócio, por exemplo).
  if auth.uid() is not null
     and pg_trigger_depth() = 0
     and p_event_type like 'lead.%' then
    if p_entity_id is not null and p_entity_kind in ('crm_lead','lead') then
      v_leads := v_leads || p_entity_id;
    end if;
    if jsonb_typeof(coalesce(p_payload,'{}'::jsonb)->'lead_id') is distinct from 'null'
       and coalesce(p_payload,'{}'::jsonb) ? 'lead_id' then
      if coalesce(p_payload->>'lead_id','') !~ v_uuid then
        raise exception 'lead_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: payload.lead_id não é um negócio válido';
      end if;
      v_leads := v_leads || (p_payload->>'lead_id')::uuid;
    end if;

    if cardinality(v_leads) = 0
       and jsonb_typeof(coalesce(p_payload,'{}'::jsonb)->'lead_ids') is distinct from 'array' then
      raise exception 'lead_event_not_visible'
        using errcode='42501',
              hint = 'emit_event: evento de negócio pedido por login precisa identificar o negócio';
    end if;

    foreach v_lead in array v_leads loop
      v_achou := false;
      select l.owner_user_id, true into v_dono, v_achou
        from public.crm_leads l
       where l.organization_id = v_org_id and l.id = v_lead;
      if not coalesce(v_achou, false)
         or not public.fn_can_view_lead(v_org_id, v_dono) then
        raise exception 'lead_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: quem tem login só emite evento de negócio para negócio que enxerga na organização';
      end if;
    end loop;

    if jsonb_typeof(coalesce(p_payload,'{}'::jsonb)->'lead_ids') = 'array' then
      if exists (
        select 1 from jsonb_array_elements(p_payload->'lead_ids') e(v)
         where jsonb_typeof(e.v) is distinct from 'string'
            or (e.v #>> '{}') !~ v_uuid
      ) then
        raise exception 'lead_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: payload.lead_ids traz um negócio inválido';
      end if;
      if exists (
        select 1
          from jsonb_array_elements_text(p_payload->'lead_ids') t(id)
          join public.crm_leads l
            on l.id = case when t.id ~ v_uuid then t.id::uuid end
         where l.organization_id <> v_org_id
            or not public.fn_can_view_lead(v_org_id, l.owner_user_id)
      ) then
        raise exception 'lead_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: quem tem login só emite evento de negócio para negócio que enxerga na organização';
      end if;
    end if;
  end if;

  -- A ORIGEM E RESERVADA AO SERVIDOR — ENTAO O SERVIDOR TEM DE ESCREVE-LA.
  --
  -- O bloco acima recusa `service_origin` vindo de chamador autenticado (42501,
  -- e com razao: e o campo que AUTORIZA efeito operacional, nao payload
  -- publico). So que ninguem o escrevia no lugar dele. Efeito medido: quem move
  -- o negocio pela IA carimba a origem no servidor (`agent-stage-sync`,
  -- `appointment-stage-move`, `handoff-stage-move`) e o follow-up nasce; quem
  -- move PELO QUADRO — o operador, pela rota HTTP autenticada — emitia um
  -- evento SEM origem, `fn_service_event_origin` caia no `service_stale` final
  -- (40001), `serviceForEvent` engolia como `stale_origin` e o follow-up nunca
  -- nascia. Sem erro em lugar nenhum: o gatilho de etapa era inalcancavel pelo
  -- caminho que o produto oferece na tela.
  --
  -- O retrato e tirado AQUI, no instante da emissao, que e exatamente a
  -- semantica de procedencia que a 0223 quer: "quando este evento nasceu, o
  -- atendimento estava assim". A resolucao do contato vem da mesma tabela de
  -- `fn_service_event_contact` — se ela nao souber resolver o tipo, nao ha o que
  -- carimbar e o evento segue sem origem, como antes.
  if not (coalesce(p_payload,'{}'::jsonb) ? 'service_origin')
     and not (coalesce(p_metadata,'{}'::jsonb) ? 'service_origin') then
    select f.contact_id into v_contact
      from public.fn_service_event_contact(v_org_id, p_event_type, p_entity_kind, p_entity_id) f;
    if v_contact is not null
       and exists(select 1 from public.contacts
                   where organization_id=v_org_id and id=v_contact
                     and not is_anonymized and is_merged_into is null) then
      v_origin := jsonb_build_object('kind','command',
        'observed', public.fn_service_observe_command(v_org_id, v_contact));
    end if;
  end if;

  insert into public.event_log
    (organization_id, event_type, entity_kind, entity_id, payload, metadata)
  values
    (v_org_id, p_event_type, p_entity_kind, p_entity_id,
     coalesce(p_payload, '{}'::jsonb)
       || case when v_origin is null then '{}'::jsonb else jsonb_build_object('service_origin', v_origin) end,
     coalesce(p_metadata, '{}'::jsonb)
       || jsonb_build_object('emitted_at', extract(epoch from now())))
  returning id into v_event_id;

  return v_event_id;
end $function$;
revoke execute on function public.emit_event(text, text, uuid, jsonb, jsonb, uuid) from public, anon;
grant  execute on function public.emit_event(text, text, uuid, jsonb, jsonb, uuid) to authenticated, service_role;
