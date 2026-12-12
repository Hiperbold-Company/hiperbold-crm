-- manifest: `conversation.archived` entra em `fn_event_log_e_registro` — a ação de automação que arquiva a conversa de quem foi dado como perdido (oficial #5619) emite esse tipo de evento-fato, e sem ele na lista o rastro nasce `pending` e morre `pending`.
--
-- A ação `archive_conversation` arquiva a conversa pelo caminho do botão
-- (`fn_service_status`) e grava o rastro no `event_log` com `status = 'done'` no
-- mesmo statement: é fato consumado, não há handler a drenar. O tipo, porém,
-- não estava em `fn_event_log_e_registro`, que é a régua do banco para qualquer
-- emissão futura do mesmo tipo (`emit_event`, `fn_log_event`, insert sem status).
--
-- `create or replace` da função com o tipo acrescentado no grupo "canal e
-- conversa", ordem alfabética; o corpo é o da última definição do fork, e a
-- única diferença é a linha `'conversation.archived'`. Sem backfill: as linhas
-- já gravadas nasceram `done`. Idempotente e re-aplicável; no `baseline.sql` a
-- edição é no lugar do bloco único (mesmo desenho da 0417 e da 0534), porque o
-- kit self-host aplica SÓ o baseline.
create or replace function public.fn_event_log_e_registro(p_event_type text)
returns boolean
language sql
immutable
set search_path to 'public', 'pg_temp'
as $$
  select p_event_type = any (array[
    -- IA e agente
    'ai.responded',
    'ai_agent.created',
    'ai_agent.published',
    'ai_agent.run_completed',
    'ai_agent.run_failed',
    'ai_agent.run_started',
    -- agente (harness) — o motor registra quando não há negócio para pendurar
    'agent.activity_unrouted',
    -- canal e conversa
    'channel_session.status_changed',
    'conversation.archived',
    'conversation.claimed',
    'conversation.transferred',
    'whatsapp.chat_id_not_recognized',
    'whatsapp.conversation_mark_failed',
    -- contato, lead, organização e plataforma ('lead.reopened' saiu na 0534: ele ganhou consumidor)
    'contact.anonymized',
    'contact.created',
    'contact.deleted',
    'contact.updated',
    'crm.activity_write_failed',
    'incident.resolved',
    'lead.bulk_assigned',
    'lead.bulk_deleted',
    'lead.bulk_tagged',
    'lead.risk_backlog_seeded',
    'lead.updated',
    'org.updated',
    'tenant.onboarded',
    'tenant.reactivated',
    'tenant.suspended',
    'user.profile_updated',
    -- mensagem ('message.failed' saiu aqui na 0417: ele ganhou consumidor)
    'message.outbound',
    'message.sending',
    'message.sent',
    -- LGPD
    'lgpd.export_delivered',
    'lgpd.export_generated',
    'lgpd.redact_applied',
    'lgpd.redact_failed'
  ]::text[]);
$$;

-- Mesma ACL da 0239 (create or replace preserva os grants; repetir deixa o
-- arquivo autocontido para quem lê só esta migration).
revoke all on function public.fn_event_log_e_registro(text) from public, anon;
grant execute on function public.fn_event_log_e_registro(text) to authenticated, service_role;
