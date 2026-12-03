-- manifest: **A IA que propõe trocar o e-mail da ficha abre um item na Central.** `agent_inbox_items.kind` ganha `troca_de_email_proposta` (drop/re-add com a lista inteira vigente; esta passa a ser a última que a reconstrói) e o índice único parcial `agent_inbox_troca_de_email_aberto_unico` (organização, contato, kind; fora o `resolved`): quando `crm_update_contact` cria a proposta de TROCA de e-mail, a equipe recebe um item que leva à ficha do contato, um por proposta enquanto ela espera (só há uma proposta de e-mail pendente por contato). Título fixo, sem o e-mail. Prova em `tests/invariants/aviso-de-troca-de-email.test.ts`.
-- 1077 — aviso na Central quando a IA propõe trocar o e-mail da ficha.
--
-- Base do CHECK: o bloco ÚNICO de `agent_inbox_items_kind_check` no `baseline.sql`, com
-- `troca_de_email_proposta` antes de `other`. A lista só CRESCE: nenhuma linha existente viola a
-- constraint nova. No baseline o valor entra no bloco único (sem segundo bloco, #159).
-- O índice é de kind novo: não há linha a deduplicar antes dele.
-- Idempotente: `drop constraint if exists` antes do `add` e `create unique index if not exists`.

alter table public.agent_inbox_items
  drop constraint if exists agent_inbox_items_kind_check;

alter table public.agent_inbox_items
  add constraint agent_inbox_items_kind_check check (kind in (
    'appointment_outcome_required',
    'appointment_recovery_review',
    'qr_rescan',
    'routing_unassigned',
    'job_dead',
    'event_dead',
    'budget_exceeded',
    'handoff',
    'promotion_review',
    'judge_unaligned',
    'followup_dead',
    'snooze_expired',
    'next_action_ambiguous',
    'risk_backlog_seeded',
    'reactivation_expired',
    'capabilities_missing',
    'message_send_stuck',
    'midia_nao_lida',
    'channel_template_review',
    'channel_number_alert',
    'promise_unfulfilled',
    'contact_proposal_expired',
    'budget_warning',
    'conhecimento_nao_indexado',
    'voice_call_missed',
    'case_stale',
    'aviso_de_caso_nao_entregue',
    'followup_sem_agente',
    'canal_mudo_sem_numero',
    'proposal_expired_notice',
    'proposal_acceptance_rate_drop',
    'proposal_promised_not_created',
    'proposta_travada',
    'proposta_pronta_para_revisao',
    'org_reativada',
    'jev_pedido_de_humano',
    'jev_parar_de_receber',
    'canal_pausado',
    'cobranca',
    'email_de_login_trocado',
    'task_due',
    'task_overdue',
    'recuperacao_da_queda',
    'cliente_sem_resposta_na_queda',
    'assinatura_desconectada',
    'aviso_de_remarcacao_nao_entregue',
    'troca_de_email_proposta',
    'other'
  ));

create unique index if not exists agent_inbox_troca_de_email_aberto_unico
  on public.agent_inbox_items (organization_id, ref_id, kind)
  where kind = 'troca_de_email_proposta' and status <> 'resolved';
