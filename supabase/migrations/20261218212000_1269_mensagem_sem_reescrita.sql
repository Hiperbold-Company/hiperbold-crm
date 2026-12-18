-- manifest: A sessão do PostgREST não reescreve o histórico de `messages` (D-258). UPDATE: gatilho invoker `trg_messages_sessao_nao_reescreve_historico` recusa (42501) toda coluna e toda chave de `metadata` fora do que as rotas de sessão gravam — entrega (`status`, `external_id`, `ack`, `error_*`, `sent_at`, `template_*`, `metadata.queued_reason`/`pulo_da_agenda`) só em saída `user`/`crm`; `body` e `metadata.interactive` só na saída própria ainda `queued`/`sending`; `metadata.crm_hidden_*` só em recebida e por gerente; `media_derived_text` só para nulo em mensagem já anonimizada; `edited_at`/`revoked_at` nunca (a rota de editar/apagar grava pelo admin). INSERT: restritiva `message_sessao_insere_so_a_propria_saida` (saída `user` do próprio login em conversa que a sessão enxerga). DELETE: restritiva `message_sessao_apaga_so_o_eco` (só o eco `external_device` de saída). `service_role`, conexão direta e funções security definer passam. Prova em `tests/invariants/mensagem-sem-reescrita.test.ts`.
-- 1269 — A sessão não reescreve o histórico de mensagens (fork Hiperbold, D-258).
--
-- O defeito. `messages` tem GRANT ALL para `authenticated`, e as policies `messages_insert`,
-- `messages_update` e `messages_delete` aceitam o papel `agent`. Com o próprio login, pela REST, um
-- atendente mudava `body`, `direction`, `sent_by_user_id`, `media_storage_path`, `status`... de
-- qualquer mensagem da empresa; apagava uma mensagem e inseria outra com o mesmo id e outro texto; e
-- inseria uma "recebida" falsa. As restritivas `message_participant_reply_is_not_history_*` só
-- limitam QUAIS linhas (as de conversa visível), nunca QUAIS colunas nem QUE linha nova.
--
-- O que a sessão grava de fato. O navegador não grava nada em `messages`; o SERVIDOR grava com o client
-- da sessão (`@/lib/supabase/server`, que chega ao banco como `authenticated`):
--   - `app/api/v1/messages/[id]/hide/route.ts` (gerente) → `metadata.crm_hidden_at`/`crm_hidden_by`
--     em mensagem recebida;
--   - `app/api/v1/messages/[id]/retry/route.ts` → `status`, `error_code`, `error_message`,
--     `external_id`, `sent_at` e `metadata.queued_reason`, em saída `user`/`crm` (só essas são
--     reenviáveis, `lib/messaging/reenvio.ts`), inclusive de OUTRA pessoa quando é gerente;
--   - `app/api/v1/messages/_handler.ts` (envio por sessão, encaminhar, reenviar):
--       INSERT da saída (`direction = 'outbound'`, `sent_via = 'user'`, `sent_by_user_id` = o ator,
--       `_handler.ts:1233-1234`); DELETE do eco `external_device` do próprio envio
--       (`removerEcoDoProprioEnvio`, `_handler.ts:162-198`); UPDATE de `status`, `error_*`,
--       `external_id`, `ack`, `template_*`, `metadata.queued_reason`, `metadata.pulo_da_agenda` e, na
--       linha recém-inserida e ainda `queued`, `body` + `metadata.interactive` (opções numeradas,
--       `_handler.ts:1712-1733`). No reenvio do gerente essas escritas caem na linha de OUTRA pessoa
--       (o id interno é o da mensagem reenviada), por isso entrega e `queued_reason`/`pulo_da_agenda`
--       valem para qualquer saída `user`/`crm`, e não só a própria;
--   - `app/api/v1/lgpd/anonymize/route.ts` → `media_derived_text = null` nas mensagens com
--     `body = '[mensagem anonimizada]'` (`lib/lgpd/cascata.ts:481-486`).
-- A edição e o apagamento (`app/api/v1/messages/[id]/route.ts`) passaram a gravar `body`/`edited_at`/
-- `revoked_at` pelo client admin, depois que o canal aceita: a sessão não grava mais essas colunas.
--
-- UPDATE por gatilho e não por REVOKE (as escritas acima continuam legítimas), FECHADO POR PADRÃO:
-- compara a linha inteira menos as colunas liberadas para aquele caso, e chave por chave do
-- `metadata`; coluna ou chave nova nasce travada. SECURITY INVOKER de propósito (como a 1090 e a
-- 1096): dentro de uma definer `current_user` é o dono, e a trava por `current_user` nunca
-- dispararia — e é isso que deixa passar as definers que redigem mensagens (LGPD, retenção,
-- suspensão).
--
-- INSERT e DELETE por policy RESTRITIVA (somam com AND às permissivas `messages_insert`/
-- `messages_delete`): a recusa continua sendo a da RLS que os chamadores já conhecem, e o DELETE
-- recusado vira "zero linhas", como o das restritivas que já existem. A conversa do INSERT é a que a
-- SESSÃO enxerga (a subconsulta em `conversations` passa pela RLS dela): é o mesmo critério do
-- `fn_can_view_conversation` mais o convite de participação, que também responde pela tela.
-- Ação de chave estrangeira (apagar contato/conversa em cascata) ignora RLS e não é afetada.
--
-- No baseline: apêndice idêntico, antes da VARREDURA da 1008.

create or replace function public.fn_messages_sessao_nao_reescreve_historico()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_entrega boolean;
  v_propria_na_fila boolean;
  v_livres text[] := array['updated_at', 'metadata'];
  v_antes jsonb;
  v_depois jsonb;
  v_meta_antes jsonb;
  v_meta_depois jsonb;
  v_coluna text;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  -- Saída do CRM: a única que o reenvio e o envio por sessão tocam.
  v_entrega := coalesce(old.direction = 'outbound' and old.sent_via in ('user', 'crm'), false);
  -- A linha que o próprio envio acabou de inserir e ainda não saiu (opções numeradas).
  v_propria_na_fila := v_entrega
    and coalesce(old.sent_by_user_id = auth.uid(), false)
    and coalesce(old.status in ('queued', 'sending'), false);

  if v_entrega then
    v_livres := v_livres || array['status', 'ack', 'error_code', 'error_message', 'external_id',
      'sent_at', 'template_name', 'template_language'];
  end if;
  if v_propria_na_fila then
    v_livres := v_livres || array['body'];
  end if;
  if new.media_derived_text is null and old.body = '[mensagem anonimizada]' then
    v_livres := v_livres || array['media_derived_text'];
  end if;

  v_antes := to_jsonb(old) - v_livres;
  v_depois := to_jsonb(new) - v_livres;
  if v_depois is distinct from v_antes then
    select k into v_coluna
      from jsonb_object_keys(v_depois) as k
     where (v_depois -> k) is distinct from (v_antes -> k)
     order by k
     limit 1;
    raise exception 'a sessão não pode reescrever o histórico da mensagem (coluna %)', coalesce(v_coluna, '?')
      using errcode = '42501';
  end if;

  -- `metadata`, chave por chave.
  v_meta_antes := coalesce(old.metadata, '{}'::jsonb);
  v_meta_depois := coalesce(new.metadata, '{}'::jsonb);
  if v_meta_depois is distinct from v_meta_antes then
    if jsonb_typeof(v_meta_antes) <> 'object' or jsonb_typeof(v_meta_depois) <> 'object' then
      raise exception 'a sessão não pode reescrever o histórico da mensagem (coluna metadata)'
        using errcode = '42501';
    end if;
    for v_coluna in
      select k
        from (select jsonb_object_keys(v_meta_antes) union select jsonb_object_keys(v_meta_depois)) as t(k)
       where (v_meta_antes -> k) is distinct from (v_meta_depois -> k)
       order by k
    loop
      if v_coluna in ('crm_hidden_at', 'crm_hidden_by') then
        continue when old.direction = 'inbound' and public.fn_role_at_least(old.organization_id, 'manager');
      elsif v_coluna in ('queued_reason', 'pulo_da_agenda') then
        continue when v_entrega;
      elsif v_coluna = 'interactive' then
        continue when v_propria_na_fila;
      end if;
      raise exception 'a sessão não pode reescrever o histórico da mensagem (coluna metadata.%)', v_coluna
        using errcode = '42501';
    end loop;
  end if;

  return new;
end;
$$;

comment on function public.fn_messages_sessao_nao_reescreve_historico() is
  '1269 (D-258): recusa à sessão do PostgREST (current_user anon/authenticated) mudar coluna ou chave de metadata de messages fora do que as rotas de sessão gravam: status/ack/error_*/external_id/sent_at/template_* e metadata.queued_reason/pulo_da_agenda só em outbound user/crm; body e metadata.interactive só na outbound própria ainda queued/sending; metadata.crm_hidden_* só em inbound e por manager; media_derived_text só para nulo com body anonimizado; edited_at/revoked_at nunca. Fechada por padrão. SECURITY INVOKER de propósito: service_role, a conexão direta e as funções security definer passam. errcode 42501.';

revoke execute on function public.fn_messages_sessao_nao_reescreve_historico() from public, anon, authenticated;

drop trigger if exists trg_messages_sessao_nao_reescreve_historico on public.messages;
create trigger trg_messages_sessao_nao_reescreve_historico
  before update on public.messages
  for each row
  execute function public.fn_messages_sessao_nao_reescreve_historico();

-- INSERT: a sessão só insere a própria saída, em conversa que ela enxerga.
drop policy if exists message_sessao_insere_so_a_propria_saida on public.messages;
create policy message_sessao_insere_so_a_propria_saida
  on public.messages as restrictive for insert to authenticated
  with check (
    direction = 'outbound'
    and sent_via = 'user'
    and sent_by_user_id = (select auth.uid())
    and exists (select 1 from public.conversations c
      where c.id = messages.conversation_id and c.organization_id = messages.organization_id)
  );

-- DELETE: a sessão só apaga o eco `external_device` de uma saída (o do próprio envio).
drop policy if exists message_sessao_apaga_so_o_eco on public.messages;
create policy message_sessao_apaga_so_o_eco
  on public.messages as restrictive for delete to authenticated
  using (
    sent_via = 'external_device'
    and direction = 'outbound'
    and external_id is not null
  );
