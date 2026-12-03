-- manifest: **Seis tipos de evento ficam reservados ao servidor, e devolver a passagem ao automático exige enxergar a conversa.** `emit_event` passa a recusar com 42501 (`reserved_message_received`) `instagram.comentario_recebido`, `automacao.aviso`, `user.mentioned`, `ai.handoff_aviso_solicitado`, `proposal.ready_for_review` e `cobranca.sinal` pedidos por login (nenhum emissor do app os pede por sessão; os consumidores disparavam automação, push com texto forjado, aviso no WhatsApp e a régua de cobrança). `fn_passagem_devolvida` pedida por login passa a recusar com 42501 (`conversation_not_visible`) a conversa que quem chama não vê (`fn_can_view_conversation` ou participante ativo, a régua de `conversations_select` e da 1076); inexistente e de outra empresa recusam igual. Sem sessão não muda; as regras da 1071 e da 1076 ficam iguais. Prova em `tests/invariants/eventos-restantes-e-passagem-exigem-visibilidade.test.ts`.
-- 1078 — tipos de evento restantes reservados ao servidor e a passagem devolvida com a visibilidade
-- da conversa.
--
-- Base do `emit_event`: a ÚLTIMA definição no fork, a da 1076 (`evento_de_conversa_exige_visibilidade`).
-- Muda só: seis tipos a mais na lista de reservados (e o comentário deles). Nenhum emissor do app
-- pede esses tipos por sessão — medido por `grep -rn` em app, lib, workers, hooks e components:
--   * `instagram.comentario_recebido`: só `fn_meta_social_registrar_comentario` (executável só pelo
--     `service_role`), chamada pela ingestão do webhook da Meta.
--   * `automacao.aviso`: só o efeito `notify` das automações (`lib/automacoes/efeitos/index.ts`,
--     client de serviço).
--   * `user.mentioned`: só a rota de notas da conversa, pelo client de serviço (`createAdminClient`).
--   * `ai.handoff_aviso_solicitado`: só o motor da passagem (`lib/agent-engine/agent/human-handoff.ts`),
--     por INSERT direto em `event_log` na conexão do servidor.
--   * `proposal.ready_for_review`: só `lib/propostas/aviso-de-revisao.ts`, chamado pela ferramenta
--     MCP de propostas (client de serviço), por INSERT direto em `event_log`.
--   * `cobranca.sinal`: só o webhook de cobrança (`app/api/v1/webhooks/cobranca/[provedor]`, client
--     de serviço).
-- Reservar (e não conferir a entidade) é o mais simples e o mais seguro: sem emissor de sessão, não
-- há forma legítima de o login pedir o tipo.
--
-- `fn_passagem_devolvida`: base é a da 0293 (a última). Muda só: com sessão, DEPOIS da guarda de
-- papel, a conversa tem de ser desta organização e visível a quem chama, pela régua de
-- `conversations_select` (a mesma da 1076). Um atendente numa empresa em que cada um vê só as
-- próprias conversas fechava a passagem (e resolvia o aviso da Central) na conversa de um colega.
-- A rota legítima (`lib/escalacao/retomada.ts`) chama pela sessão DEPOIS de soltar a conversa e
-- devolvê-la à IA pela mesma sessão (o UPDATE em `conversations` já passou pela RLS), então quem
-- chama de verdade enxerga a conversa. Sem sessão (cron de devolução, worker) não muda.
-- `create or replace` de assinatura inalterada preserva os privilégios; revoke/grant repetidos.
-- Idempotente.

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
  v_lote uuid[] := '{}'::uuid[];
  v_tolerados uuid[] := '{}'::uuid[];
  v_compromissos uuid[] := '{}'::uuid[];
  v_conversas uuid[] := '{}'::uuid[];
  v_mensagens uuid[] := '{}'::uuid[];
  v_contatos uuid[] := '{}'::uuid[];
  v_da_mensagem uuid[] := '{}'::uuid[];
  v_ve_tudo boolean;
  v_vistos bigint;
  v_ocultos bigint;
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
  -- `ad_conversion.retry_requested` e `ad_conversion.click_retry_requested` entram pela 1071: só
  -- `fn_solicitar_reenvio_conversao`/`fn_solicitar_reenvio_meta_ctwa_click` os emitem, executáveis
  -- só pelo `service_role` (as rotas de reenvio chamam com a chave de serviço). Pedidos por login,
  -- reenviavam à Meta a conversão de um negócio que a pessoa pode nem enxergar.
  -- `ai_agent.dispatch_requested`, `ai.handoff_triggered`, `media.persist_requested` e
  -- `media.derive_requested` entram pela 1076: só a ingestão, o motor e os workers (chave de
  -- serviço) os emitem. Pedidos por login, acordavam a IA para responder numa conversa, pausavam o
  -- follow-up dela ou mandavam baixar e derivar a mídia de uma mensagem de outra pessoa.
  -- `instagram.comentario_recebido`, `automacao.aviso`, `user.mentioned`,
  -- `ai.handoff_aviso_solicitado`, `proposal.ready_for_review` e `cobranca.sinal` entram pela 1078:
  -- só o servidor os emite (a gravação do comentário pela chave de serviço, o motor das automações,
  -- a rota de notas pelo client de serviço, o motor da passagem, a ferramenta MCP de propostas e o
  -- webhook de cobrança). Pedidos por login, disparavam automação de comentário com autor e texto
  -- inventados, push com texto forjado para um colega, aviso de passagem no WhatsApp de quem
  -- atende, aviso de proposta e a régua de cobrança da empresa.
  if auth.uid() is not null and p_event_type in (
    'message.received','appointment.outcome_confirmed',
    'ai.case_opened','ai.case_closed','contact.birthday','contact.phone_added',
    'lead.date_field_due','lead.stage_stale','voice_call.missed',
    'appointment.voice_reschedule_notice_requested','conversation.autonomous_turn_revoked',
    'ad_conversion.retry_requested','ad_conversion.click_retry_requested',
    'ai_agent.dispatch_requested','ai.handoff_triggered','media.persist_requested','media.derive_requested',
    'instagram.comentario_recebido','automacao.aviso','user.mentioned',
    'ai.handoff_aviso_solicitado','proposal.ready_for_review','cobranca.sinal'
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
  --   * `entity_id` não nulo é SEMPRE conferido como negócio, QUALQUER que seja o
  --     `entity_kind`: os consumidores de `lead.*` leem o `entity_id` sem olhar o
  --     kind, então trocar o kind não pode tirar o id da conferência.
  --   * `payload.lead_id` e cada id de `payload.lead_ids` (o evento agregado do
  --     lote, que chega sem `entity_id`) também. `lead_ids` tem de ser lista de
  --     UUIDs, com no máximo 50 (o `MAX_BULK` de `/api/v1/leads/bulk`), e lista
  --     vazia não identifica negócio nenhum.
  --   * Id que não é negócio visível DESTA organização — inexistente, de outra
  --     empresa ou fora da visão — recusa com a MESMA mensagem e o MESMO hint: a
  --     resposta não diz se um UUID existe noutra empresa.
  --   * Exceção única: `lead.bulk_deleted` emite DEPOIS de apagar, então os ids do
  --     lote já não existem. Nele, id de `lead_ids` que não é negócio desta
  --     organização é ignorado (inexistente e de outra empresa, igual); o que ainda
  --     é desta organização tem de ser visível.
  --   * `lead.*` sem negócio identificável vindo do login: 42501 (nenhum emissor do
  --     app faz isso).
  -- A conferência é UMA consulta para o conjunto (não uma por id); quem vê a
  -- organização inteira (`fn_can_view_lead` com um dono que não é ele = visão total)
  -- não paga a régua por linha.
  -- Não muda: chamada sem sessão (`service_role`, workers, crons) e a emissão que
  -- nasce de um GATILHO (`pg_trigger_depth() > 0`), que roda na sessão de quem
  -- escreveu a linha: a escrita já passou pela RLS, e recusar aqui desfaria a própria
  -- escrita (o `lead.assigned` de quem repassa o negócio, por exemplo).
  if auth.uid() is not null
     and pg_trigger_depth() = 0
     and p_event_type like 'lead.%' then
    if p_entity_id is not null then
      v_leads := v_leads || p_entity_id;
    end if;
    if coalesce(p_payload,'{}'::jsonb) ? 'lead_id'
       and jsonb_typeof(p_payload->'lead_id') <> 'null' then
      if jsonb_typeof(p_payload->'lead_id') <> 'string'
         or (p_payload->>'lead_id') !~ v_uuid then
        raise exception 'lead_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: payload.lead_id não é um negócio válido';
      end if;
      v_leads := v_leads || (p_payload->>'lead_id')::uuid;
    end if;

    if coalesce(p_payload,'{}'::jsonb) ? 'lead_ids'
       and jsonb_typeof(p_payload->'lead_ids') <> 'null' then
      if jsonb_typeof(p_payload->'lead_ids') <> 'array'
         or exists (
           select 1 from jsonb_array_elements(p_payload->'lead_ids') e(v)
            where jsonb_typeof(e.v) <> 'string' or (e.v #>> '{}') !~ v_uuid
         ) then
        raise exception 'lead_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: payload.lead_ids traz um negócio inválido';
      end if;
      if jsonb_array_length(p_payload->'lead_ids') > 50 then
        raise exception 'lead_event_batch_too_large'
          using errcode='22023',
                hint = 'emit_event: payload.lead_ids aceita no máximo 50 negócios (o teto do lote)';
      end if;
      select coalesce(array_agg(distinct t.id::uuid), '{}'::uuid[]) into v_lote
        from jsonb_array_elements_text(p_payload->'lead_ids') t(id);
    end if;

    if p_event_type = 'lead.bulk_deleted' then
      v_tolerados := v_lote;
    else
      v_leads := v_leads || v_lote;
    end if;
    select coalesce(array_agg(distinct x), '{}'::uuid[]) into v_leads from unnest(v_leads) x;

    if cardinality(v_leads) = 0 and cardinality(v_tolerados) = 0 then
      raise exception 'lead_event_not_visible'
        using errcode='42501',
              hint = 'emit_event: evento de negócio pedido por login precisa identificar o negócio';
    end if;

    -- Visão total na organização: `fn_can_view_lead` para um dono que não é quem chama
    -- só é verdade para quem vê tudo (plataforma, viewer+/manager/admin ou modo `all`).
    v_ve_tudo := public.fn_can_view_lead(v_org_id, '00000000-0000-0000-0000-000000000000'::uuid);
    select count(*) filter (where l.id = any(v_leads) and l.visivel),
           count(*) filter (where l.id = any(v_tolerados) and not l.visivel)
      into v_vistos, v_ocultos
      from (
        select x.id,
               case when v_ve_tudo then true
                    else public.fn_can_view_lead(v_org_id, x.owner_user_id) end as visivel
          from public.crm_leads x
         where x.organization_id = v_org_id
           and x.id = any(v_leads || v_tolerados)
      ) l;
    if v_vistos <> cardinality(v_leads) or v_ocultos > 0 then
      raise exception 'lead_event_not_visible'
        using errcode='42501',
              hint = 'emit_event: quem tem login só emite evento de negócio para negócio que enxerga na organização';
    end if;
  end if;

  -- Evento de COMPROMISSO pedido pelo login exige ENXERGAR o compromisso (1071),
  -- pela régua da policy `calendar_appointments_select`: `fn_can_view_appointment`
  -- ou a opção "agenda dos colegas" ligada. Quem emite `appointment.*` por sessão é
  -- a Agenda (`app/api/v1/agenda/agendamentos/_handler.ts`), DEPOIS de gravar o
  -- compromisso pela própria regra dela, então o emissor legítimo enxerga o que
  -- emite. `entity_id` não nulo (qualquer kind) e `payload.appointment_id` são
  -- conferidos; inexistente, de outra empresa ou fora da visão recusa igual; sem
  -- compromisso identificável recusa. Sem sessão e gatilho não mudam.
  if auth.uid() is not null
     and pg_trigger_depth() = 0
     and p_event_type like 'appointment.%' then
    if p_entity_id is not null then
      v_compromissos := v_compromissos || p_entity_id;
    end if;
    if coalesce(p_payload,'{}'::jsonb) ? 'appointment_id'
       and jsonb_typeof(p_payload->'appointment_id') <> 'null' then
      if jsonb_typeof(p_payload->'appointment_id') <> 'string'
         or (p_payload->>'appointment_id') !~ v_uuid then
        raise exception 'appointment_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: payload.appointment_id não é um compromisso válido';
      end if;
      v_compromissos := v_compromissos || (p_payload->>'appointment_id')::uuid;
    end if;
    select coalesce(array_agg(distinct x), '{}'::uuid[]) into v_compromissos from unnest(v_compromissos) x;
    if cardinality(v_compromissos) = 0 then
      raise exception 'appointment_event_not_visible'
        using errcode='42501',
              hint = 'emit_event: evento de compromisso pedido por login precisa identificar o compromisso';
    end if;
    select count(*) into v_vistos
      from public.calendar_appointments a
     where a.organization_id = v_org_id
       and a.id = any(v_compromissos)
       and (public.fn_can_view_appointment(a.organization_id, a.owner_user_id)
            or (a.organization_id in (select public.fn_user_org_ids())
                and public.fn_colegas_podem_mexer_na_agenda(a.organization_id))
            -- Serviço coletivo sem profissional é agenda da EQUIPE: o app deixa qualquer
            -- membro mexer (`exigeDonoDoCompromisso`), e o evento dessa mudança tem de sair.
            or (a.organization_id in (select public.fn_user_org_ids())
                and a.service_occurrence_id is not null
                and a.owner_user_id is null));
    if v_vistos <> cardinality(v_compromissos) then
      raise exception 'appointment_event_not_visible'
        using errcode='42501',
              hint = 'emit_event: quem tem login só emite evento de compromisso para compromisso que enxerga na organização';
    end if;
  end if;

  -- Evento de CONVERSA, MENSAGEM e CONTATO pedido pelo login exige ENXERGAR o alvo (1076), no
  -- molde da regra de negócio acima. Numa empresa em que cada atendente vê só as próprias
  -- conversas, um agent emitia `conversation.*` (ou `message.*`, ou `ai.handoff_resolved`) para a
  -- conversa de um colega e disparava regra, follow-up e mensagem para ela.
  --   * A régua da conversa é a da policy `conversations_select`: `fn_can_view_conversation` OU
  --     participante ativo do atendimento em conjunto (contato não pessoal).
  --   * `conversation.*` e `ai.handoff_resolved`: `entity_id` não nulo é a conversa, QUALQUER que
  --     seja o kind. `message.*`: `entity_id` (e `payload.message_id`) é a mensagem, que tem de ser
  --     desta organização, e a conversa DELA entra na régua. `contact.*`: `entity_id` (e
  --     `payload.contact_id`) tem de ser contato desta organização (contato é visível à organização
  --     inteira; não há régua por pessoa). Nas três famílias `payload.conversation_id` também é
  --     conferido.
  --   * Inexistente, de outra empresa ou fora da visão recusa com a MESMA mensagem e o MESMO hint.
  --     Sem alvo identificável recusa.
  --   * `contact.deleted` sai DEPOIS de apagar (rota e lote) e por isso NÃO confere o contato: o
  --     id costuma já não existir. Contato que ainda existe nesta organização passaria de qualquer
  --     forma; id que não é desta organização (inexistente ou de outra empresa, igual) é aceito
  --     sem efeito, como no `lead.bulk_deleted`. A conversa do `payload.conversation_id` segue
  --     conferida.
  --   * Fora de `contact.*`, `payload.contact_id`, quando vem, tem de ser o contato da conversa (e
  --     da mensagem) conferida: o consumidor de `ai.handoff_resolved` retomava o follow-up pausado
  --     do contato do payload, então a conversa própria com o contato do cliente de um colega
  --     reativava o follow-up desse cliente.
  --   * Exceção única e estreita: `conversation.transferred`. A rota de transferência emite pela
  --     sessão DEPOIS de `fn_conversation_assign`, quando quem transferiu já pode não enxergar a
  --     conversa. Ela passa quando a ÚLTIMA linha de `conversation_assignment_events` daquela
  --     conversa foi gravada por quem chama (`changed_by = auth.uid()`), com `reason = 'transfer'`,
  --     há no máximo 2 minutos, e o `payload.assigned_to_user_id` (quando vem) é o destino gravado.
  --     A linha é prova do banco: só `fn_conversation_assign` a escreve (o login só tem SELECT na
  --     tabela), e ela só atribui conversa que quem chama enxerga.
  -- Não muda: chamada sem sessão e emissão nascida de gatilho.
  if auth.uid() is not null
     and pg_trigger_depth() = 0
     and (p_event_type like 'conversation.%' or p_event_type like 'message.%'
          or p_event_type like 'contact.%' or p_event_type = 'ai.handoff_resolved') then
    if coalesce(p_payload,'{}'::jsonb) ? 'conversation_id'
       and jsonb_typeof(p_payload->'conversation_id') <> 'null' then
      if jsonb_typeof(p_payload->'conversation_id') <> 'string'
         or (p_payload->>'conversation_id') !~ v_uuid then
        raise exception 'conversation_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: payload.conversation_id não é uma conversa válida';
      end if;
      v_conversas := v_conversas || (p_payload->>'conversation_id')::uuid;
    end if;

    if p_event_type like 'message.%' then
      if p_entity_id is not null then
        v_mensagens := v_mensagens || p_entity_id;
      end if;
      if coalesce(p_payload,'{}'::jsonb) ? 'message_id'
         and jsonb_typeof(p_payload->'message_id') <> 'null' then
        if jsonb_typeof(p_payload->'message_id') <> 'string'
           or (p_payload->>'message_id') !~ v_uuid then
          raise exception 'conversation_event_not_visible'
            using errcode='42501',
                  hint = 'emit_event: payload.message_id não é uma mensagem válida';
        end if;
        v_mensagens := v_mensagens || (p_payload->>'message_id')::uuid;
      end if;
      select coalesce(array_agg(distinct x), '{}'::uuid[]) into v_mensagens from unnest(v_mensagens) x;
      if cardinality(v_mensagens) = 0 then
        raise exception 'conversation_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: evento de mensagem pedido por login precisa identificar a mensagem';
      end if;
      select count(*),
             coalesce(array_agg(m.conversation_id) filter (where m.conversation_id is not null), '{}'::uuid[])
        into v_vistos, v_da_mensagem
        from public.messages m
       where m.organization_id = v_org_id
         and m.id = any(v_mensagens);
      if v_vistos <> cardinality(v_mensagens) then
        raise exception 'conversation_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: quem tem login só emite evento de conversa, mensagem ou contato para o que enxerga na organização';
      end if;
      v_conversas := v_conversas || v_da_mensagem;
    elsif p_event_type like 'contact.%' then
      if p_entity_id is not null then
        v_contatos := v_contatos || p_entity_id;
      end if;
      if coalesce(p_payload,'{}'::jsonb) ? 'contact_id'
         and jsonb_typeof(p_payload->'contact_id') <> 'null' then
        if jsonb_typeof(p_payload->'contact_id') <> 'string'
           or (p_payload->>'contact_id') !~ v_uuid then
          raise exception 'conversation_event_not_visible'
            using errcode='42501',
                  hint = 'emit_event: payload.contact_id não é um contato válido';
        end if;
        v_contatos := v_contatos || (p_payload->>'contact_id')::uuid;
      end if;
      select coalesce(array_agg(distinct x), '{}'::uuid[]) into v_contatos from unnest(v_contatos) x;
      if cardinality(v_contatos) = 0 then
        raise exception 'conversation_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: evento de contato pedido por login precisa identificar o contato';
      end if;
      -- `contact.deleted`: sem conferência do contato (ver o cabeçalho do bloco).
      if p_event_type <> 'contact.deleted' then
        select count(*) into v_vistos
          from public.contacts k
         where k.organization_id = v_org_id
           and k.id = any(v_contatos);
        if v_vistos <> cardinality(v_contatos) then
          raise exception 'conversation_event_not_visible'
            using errcode='42501',
                  hint = 'emit_event: quem tem login só emite evento de conversa, mensagem ou contato para o que enxerga na organização';
        end if;
      end if;
    else
      if p_entity_id is not null then
        v_conversas := v_conversas || p_entity_id;
      end if;
      if cardinality(v_conversas) = 0 then
        raise exception 'conversation_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: evento de conversa pedido por login precisa identificar a conversa';
      end if;
    end if;

    select coalesce(array_agg(distinct x), '{}'::uuid[]) into v_conversas from unnest(v_conversas) x;
    if cardinality(v_conversas) > 0 then
      select count(*) into v_vistos
        from public.conversations c
       where c.organization_id = v_org_id
         and c.id = any(v_conversas)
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
                           and pc.is_personal))
              or (p_event_type = 'conversation.transferred'
                  and c.id = p_entity_id
                  and coalesce((
                    select e.changed_by = auth.uid()
                           and e.reason = 'transfer'
                           and e.created_at >= now() - interval '2 minutes'
                           and (coalesce(p_payload->'assigned_to_user_id', 'null'::jsonb) = 'null'::jsonb
                                or p_payload->'assigned_to_user_id' = to_jsonb(e.to_user_id::text))
                      from public.conversation_assignment_events e
                     where e.organization_id = c.organization_id
                       and e.conversation_id = c.id
                     order by e.created_at desc, e.id desc
                     limit 1), false)));
      if v_vistos <> cardinality(v_conversas) then
        raise exception 'conversation_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: quem tem login só emite evento de conversa, mensagem ou contato para o que enxerga na organização';
      end if;
    end if;

    if p_event_type not like 'contact.%'
       and coalesce(p_payload,'{}'::jsonb) ? 'contact_id'
       and jsonb_typeof(p_payload->'contact_id') <> 'null' then
      if jsonb_typeof(p_payload->'contact_id') <> 'string'
         or (p_payload->>'contact_id') !~ v_uuid then
        raise exception 'conversation_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: payload.contact_id não é um contato válido';
      end if;
      if (cardinality(v_conversas) = 0 and cardinality(v_mensagens) = 0)
         or exists (
              select 1 from public.conversations c
               where c.organization_id = v_org_id
                 and c.id = any(v_conversas)
                 and c.contact_id is distinct from (p_payload->>'contact_id')::uuid)
         or exists (
              select 1 from public.messages m
               where m.organization_id = v_org_id
                 and m.id = any(v_mensagens)
                 and m.contact_id is distinct from (p_payload->>'contact_id')::uuid) then
        raise exception 'conversation_event_not_visible'
          using errcode='42501',
                hint = 'emit_event: quem tem login só emite evento de conversa, mensagem ou contato para o que enxerga na organização';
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

create or replace function public.fn_passagem_devolvida(
  p_organization_id uuid,
  p_conversation_id uuid
) returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_fechadas integer;
begin
  -- Mesmo padrão de `fn_conversation_assign`: quando há sessão, ela precisa ser
  -- de um membro `agent`+ da organização. Sem sessão (worker com service key) a
  -- checagem não se aplica — quem tem a chave já tem tudo.
  if auth.uid() is not null
     and not public.fn_role_at_least(p_organization_id, 'agent') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'caller must be an active agent+ member of the organization';
  end if;

  -- 1078: com sessão, a conversa tem de ser desta organização e visível a quem chama, pela régua
  -- de `conversations_select` (`fn_can_view_conversation` ou participante ativo de contato não
  -- pessoal), a mesma do `emit_event` da 1076. Inexistente, de outra empresa ou fora da visão
  -- recusa com a mesma mensagem.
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
    raise exception 'conversation_not_visible'
      using errcode = '42501',
            hint = 'fn_passagem_devolvida: quem tem login só devolve a passagem de conversa que enxerga na organização';
  end if;

  update public.passagens_de_atendimento
     set reconhecido_em = now()
   where organization_id = p_organization_id
     and conversation_id = p_conversation_id
     and reconhecido_em is null;
  get diagnostics v_fechadas = row_count;

  update public.agent_inbox_items
     set status = 'resolved',
         resolved_at = now()
   where organization_id = p_organization_id
     and kind = 'handoff'
     and ref_kind = 'conversation'
     and ref_id = p_conversation_id
     and status = 'open';

  return v_fechadas;
end;
$$;

revoke all     on function public.fn_passagem_devolvida(uuid, uuid) from public, anon;
grant  execute on function public.fn_passagem_devolvida(uuid, uuid) to authenticated, service_role;
