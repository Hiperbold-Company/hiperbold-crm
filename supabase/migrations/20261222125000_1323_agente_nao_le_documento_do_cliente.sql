-- manifest: ai_agent_versions.document_reading_enabled (padrão true) desliga, por agente, a leitura dos documentos que o cliente envia; entra na trava da versão publicada, e fn_leitura_de_documentos_da_conversa diz a quem lê sem agente definido se algum agente da conversa a desligou
--
-- `ai_agent_versions.document_reading_enabled`: o agente lê ou não os documentos (PDF, Word, planilha) que o
-- CLIENTE envia. Padrão `true`: quem já usa segue igual. `multimodal_input` não serve, porque governa também a imagem.
--
-- - A garantia é do código, na entrada do turno: desligada, nem o texto extraído (inclusive o de antes), nem o arquivo,
--   nem o nome dele chegam ao modelo.
-- - A coluna entra na trava da versão publicada: mudar a leitura exige versão nova, como todo conteúdo.
-- - `fn_leitura_de_documentos_da_conversa` responde a quem lê a conversa SEM agente definido (extração do texto,
--   roteador, classificadores): 'nao_le' = todo agente que pode atender está desligado; 'misto' = algum está; 'le' = nenhum.
--   Pausado conta (pode voltar); arquivado e sem versão publicada, não. Só o servidor a chama.

alter table public.ai_agent_versions
  add column if not exists document_reading_enabled boolean not null default true;

comment on column public.ai_agent_versions.document_reading_enabled is
  'Se false, documento enviado pelo cliente (PDF, Word, planilha) não chega ao modelo: nem texto, nem arquivo, nem nome.';

create or replace function fn_ai_agent_version_content_immutable() returns trigger
-- search_path fixo na PRÓPRIA definição: um create or replace sem a cláusula
-- apaga o alter function ... set search_path da 0521 (invariante
-- tests/invariants/avisos-do-security-advisor.test.ts).
language plpgsql set search_path = '' as $fn$
begin
  if old.status <> 'draft' and (
       new.system_prompt          is distinct from old.system_prompt
    or new.provider               is distinct from old.provider
    or new.model                  is distinct from old.model
    or new.credential_id          is distinct from old.credential_id
    or new.tool_ids               is distinct from old.tool_ids
    or new.trigger_config         is distinct from old.trigger_config
    or new.channel_session_id     is distinct from old.channel_session_id
    or new.max_steps              is distinct from old.max_steps
    or new.token_budget           is distinct from old.token_budget
    or new.cost_budget_cents      is distinct from old.cost_budget_cents
    or new.history_message_window is distinct from old.history_message_window
    or new.history_token_window   is distinct from old.history_token_window
    or new.handoff_keywords       is distinct from old.handoff_keywords
    or new.handoff_tool_enabled   is distinct from old.handoff_tool_enabled
    or new.handoff_legal_enabled  is distinct from old.handoff_legal_enabled
    or new.followup               is distinct from old.followup
    or new.multimodal_input       is distinct from old.multimodal_input
    or new.document_reading_enabled is distinct from old.document_reading_enabled
    or new.video_frames_enabled   is distinct from old.video_frames_enabled
    or new.split_messages         is distinct from old.split_messages
    or new.split_max_chars        is distinct from old.split_max_chars
    or new.cases_enabled          is distinct from old.cases_enabled
    or new.operator_enabled       is distinct from old.operator_enabled
    or new.operator_model         is distinct from old.operator_model
    or new.operator_tool_ids      is distinct from old.operator_tool_ids
    or new.pipeline_ids           is distinct from old.pipeline_ids
    or new.knowledge_source_ids   is distinct from old.knowledge_source_ids
    or new.proposal_ai_draft_enabled is distinct from old.proposal_ai_draft_enabled
    or new.inbound_debounce_ms    is distinct from old.inbound_debounce_ms
    or new.reply_min_interval_ms  is distinct from old.reply_min_interval_ms
    or new.voz_enabled            is distinct from old.voz_enabled
    or new.voz_quando             is distinct from old.voz_quando
    or new.version_number         is distinct from old.version_number
    or new.agent_id               is distinct from old.agent_id
    or new.organization_id        is distinct from old.organization_id
  ) then
    raise exception 'ai_agent_versions % é imutável (status=%): mudança de conteúdo = versão draft nova; rollback = revert (clona + publica)',
      old.id, old.status;
  end if;
  return new;
end;
$fn$;

create or replace function public.fn_leitura_de_documentos_da_conversa(p_organization_id uuid, p_conversation_id uuid)
returns text
language sql
stable
set search_path = public, pg_temp
as $$
 with c as (
  select cv.id, cv.channel_session_id, cv.active_ai_agent_id
    from public.conversations cv
   where cv.organization_id = p_organization_id and cv.id = p_conversation_id
 ), r as (
  select ro.id, ro.fallback_agent_id, ro.config
    from public.ai_routers ro
    join c on c.channel_session_id = ro.channel_session_id
   where ro.organization_id = p_organization_id and ro.is_active
 ), candidatos as (
  select c.active_ai_agent_id::text as agent_id from c
  union select a.id::text
    from public.ai_agents a
    join public.ai_agent_versions v on v.id = a.published_version_id and v.organization_id = a.organization_id
    join c on c.channel_session_id = v.channel_session_id
   where a.organization_id = p_organization_id
  union select r.fallback_agent_id::text from r
  union select m.agent_id::text
    from public.ai_router_members m join r on r.id = m.router_id
   where m.organization_id = p_organization_id
  union select rota.valor ->> 'agent_id'
    from r cross join lateral jsonb_array_elements(
      case when jsonb_typeof(r.config -> 'sender_routes') = 'array' then r.config -> 'sender_routes' else '[]'::jsonb end
    ) as rota(valor)
  union select ca.agent_id::text
    from public.campaign_recipients cr
    join public.campaigns ca on ca.id = cr.campaign_id and ca.organization_id = cr.organization_id
   where cr.organization_id = p_organization_id and cr.conversation_id = p_conversation_id
 ), lidos as (
  select v.document_reading_enabled as le
    from candidatos k
    join public.ai_agents a on a.id::text = k.agent_id and a.organization_id = p_organization_id and a.archived_at is null
    join public.ai_agent_versions v
      on v.id = a.published_version_id and v.organization_id = a.organization_id and v.status = 'published'
 )
 select case
   when count(*) filter (where not le) = 0 then 'le'
   when count(*) filter (where le) = 0 then 'nao_le'
   else 'misto'
 end
 from lidos;
$$;
revoke all on function public.fn_leitura_de_documentos_da_conversa(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_leitura_de_documentos_da_conversa(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
