-- manifest: A sessão do PostgREST (anon/authenticated) não reescreve o histórico de `messages` (D-258): gatilho invoker `trg_messages_sessao_nao_reescreve_historico` recusa (42501) o UPDATE de qualquer coluna fora do que as rotas de sessão gravam — `metadata` sempre; estado de entrega só em mensagem de saída; `body`/`edited_at`/`revoked_at` só na saída própria (`user`/`crm` do próprio login: edição, apagar e as opções numeradas do envio); `media_derived_text` só para nulo (LGPD). `service_role`, conexão direta e funções security definer passam. Prova em `tests/invariants/mensagem-sem-reescrita.test.ts`.
-- 1269 — A sessão não reescreve o histórico de mensagens (fork Hiperbold, D-258).
--
-- O defeito. `messages` tem GRANT ALL para `authenticated`, e a policy `messages_update` aceita o
-- papel `agent`. Com o próprio login, pela REST, um atendente mudava `body`, `direction`,
-- `sent_by_user_id`, `media_storage_path`, `external_id`, `status`... de qualquer mensagem da
-- empresa. A restritiva `message_participant_reply_is_not_history_update` só limita QUAIS linhas
-- (as de conversa visível), nunca QUAIS colunas.
--
-- Por gatilho e não por REVOKE: o navegador não grava nada em `messages`, mas o SERVIDOR grava com o
-- client da sessão (`@/lib/supabase/server`, que chega ao banco como `authenticated`):
--   - `app/api/v1/messages/[id]/hide/route.ts`  → `metadata` (ocultar recebida);
--   - `app/api/v1/messages/[id]/route.ts`       → `body` + `edited_at` (editar) ou `revoked_at` (apagar),
--     só em saída própria `user`/`crm`;
--   - `app/api/v1/messages/[id]/retry/route.ts` → `status`, `error_code`, `error_message`,
--     `external_id`, `metadata`, `sent_at` (gerente reenvia saída de outra pessoa);
--   - `app/api/v1/messages/_handler.ts` (envio por sessão, encaminhar, reenviar) → `status`,
--     `error_*`, `external_id`, `ack`, `metadata`, `template_name`/`template_language` e `body`
--     (opções numeradas, na linha que o próprio envio acabou de inserir com `sent_via = 'user'` e
--     `sent_by_user_id` = o ator — `_handler.ts:1233-1234`; o reenvio não manda opções);
--   - `app/api/v1/lgpd/anonymize/route.ts` → `media_derived_text = null` (`lib/lgpd/cascata.ts`).
-- Revogar UPDATE quebraria tudo isso. A trava é FECHADA POR PADRÃO: compara a linha inteira menos as
-- colunas liberadas para aquele caso, e coluna nova nasce travada.
--
-- SECURITY INVOKER de propósito (como a 1090 e a 1096): dentro de uma definer `current_user` é o dono, e
-- a trava por `current_user` nunca dispararia — e é exatamente isso que deixa passar as definers que
-- redigem mensagens (LGPD, retenção, suspensão).
--
-- No baseline: apêndice idêntico, antes da VARREDURA da 1008.

create or replace function public.fn_messages_sessao_nao_reescreve_historico()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_saida boolean;
  v_propria boolean;
  v_livres text[] := array['updated_at', 'metadata'];
  v_antes jsonb;
  v_depois jsonb;
  v_coluna text;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  v_saida := coalesce(old.direction = 'outbound', false);
  v_propria := v_saida
    and coalesce(old.sent_via in ('user', 'crm'), false)
    and coalesce(old.sent_by_user_id = auth.uid(), false);

  if v_saida then
    v_livres := v_livres || array['status', 'ack', 'error_code', 'error_message', 'external_id',
      'sent_at', 'template_name', 'template_language'];
  end if;
  if v_propria then
    v_livres := v_livres || array['body', 'edited_at', 'revoked_at'];
  end if;
  if new.media_derived_text is null then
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

  return new;
end;
$$;

comment on function public.fn_messages_sessao_nao_reescreve_historico() is
  '1269 (D-258): recusa à sessão do PostgREST (current_user anon/authenticated) mudar coluna de messages fora do que as rotas de sessão gravam: metadata sempre; status/ack/error_*/external_id/sent_at/template_* só em outbound; body/edited_at/revoked_at só na outbound própria (user/crm, sent_by_user_id = auth.uid()); media_derived_text só para nulo. Fechada por padrão. SECURITY INVOKER de propósito: service_role, a conexão direta e as funções security definer passam. errcode 42501.';

revoke execute on function public.fn_messages_sessao_nao_reescreve_historico() from public, anon, authenticated;

drop trigger if exists trg_messages_sessao_nao_reescreve_historico on public.messages;
create trigger trg_messages_sessao_nao_reescreve_historico
  before update on public.messages
  for each row
  execute function public.fn_messages_sessao_nao_reescreve_historico();
