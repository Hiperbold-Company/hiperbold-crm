-- manifest: A sessão do PostgREST deixa de escrever em `messages` (D-258): `revoke insert, update, delete, truncate` de `authenticated`/`anon`; toda escrita do servidor vai pelo client admin com `organization_id` + `id` no filtro. Sai a versão anterior desta migration (gatilho `trg_messages_sessao_nao_reescreve_historico` e as restritivas `message_sessao_*`). `fn_apagar_contato_com_historico` e `fn_excluir_contatos_em_lote` passam a security definer e repetem no corpo organização, papel (agent / manager), MFA, suporte e visibilidade da conversa. Prova em `tests/invariants/mensagem-sem-reescrita.test.ts` e `tests/invariants/exclusao-de-contato-definer.test.ts`.
-- 1269 — A sessão não escreve em `messages` (fork Hiperbold, D-258).
--
-- O defeito. `messages` tinha GRANT ALL para `authenticated`, e as policies `messages_insert`,
-- `messages_update` e `messages_delete` aceitam o papel `agent`. Com o próprio login, pela REST, um
-- atendente reescrevia texto, autor, direção e mídia de qualquer mensagem da empresa, apagava uma e
-- inseria outra com o mesmo id, ou inseria uma "recebida" falsa.
--
-- A correção. A sessão perde INSERT/UPDATE/DELETE/TRUNCATE na tabela. O servidor, que gravava com o
-- client da sessão, passa a gravar pelo client admin, DEPOIS de decidir a autorização com leituras
-- da sessão sob RLS (conversa visível, autor, papel, janela de 15 min, gerente para reenviar a de
-- outra pessoa e para ocultar):
--   - `app/api/v1/messages/_handler.ts` (envio por sessão, encaminhar, reenviar: parâmetro `escrita`);
--   - `app/api/v1/messages/[id]/route.ts` (editar/apagar), `[id]/retry`, `[id]/hide`;
--   - `lib/lgpd/cascata.ts` (`media_derived_text` da anonimização).
-- As duas exclusões de contato chamadas pela sessão apagavam mensagens como security invoker; viram
-- definer e repetem no corpo o que a RLS decidia. As demais funções que escrevem em `messages` já
-- eram definer.
--
set lock_timeout = '3s';

-- 1. A versão anterior desta mesma migration (gatilho de colunas + duas restritivas) sai: a trava
--    passa a ser de privilégio, não de linha nem de coluna.
drop trigger if exists trg_messages_sessao_nao_reescreve_historico on public.messages;
drop function if exists public.fn_messages_sessao_nao_reescreve_historico();
drop policy if exists message_sessao_insere_so_a_propria_saida on public.messages;
drop policy if exists message_sessao_apaga_so_o_eco on public.messages;

-- 2. A sessão não escreve em `messages`. Explícito, como na 0258: o default ACL de TABELAS do
--    Supabase concede tudo a anon/authenticated, e o `GRANT ALL` do dump só acrescenta.
revoke insert, update, delete, truncate on table public.messages from authenticated, anon;

-- A tabela virou "só do servidor": as travas `support_write_*` dela saem (a função só as mantém
-- onde a sessão escreve; ver tests/invariants/travas-de-suporte-cobrem-toda-tabela-na-instalacao).
do $hb_1269_travas$ begin perform public.fn_aplicar_travas_de_suporte(); end $hb_1269_travas$;

-- 3. As duas exclusões de contato chamadas pela sessão apagavam `messages` como invoker. Passam a
--    definer e repetem, no corpo, o que a RLS decidia: organização da sessão, papel mínimo da rota,
--    prova de MFA, suporte só leitura e conversa fora do alcance. `auth.uid()` nulo (service_role,
--    rota por token) segue sem esse filtro, como antes.
create or replace function public.fn_apagar_contato_com_historico(p_contact_id uuid, p_organization_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null then
    -- O que a RLS fazia: fora do alcance, nada sai e a rota responde 404.
    if not public.fn_session_mfa_proven() then
      return false;
    end if;
    if not (
      public.fn_is_platform_admin_full()
      or (p_organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(p_organization_id, 'agent'))
    ) then
      return false;
    end if;
    if not public.fn_support_write_allowed(p_organization_id) then
      raise exception using errcode = '42501', message = 'support_readonly';
    end if;
    -- Conversa que a pessoa não enxerga não sai por ela (antes a RLS a deixava de fora e o
    -- RESTRICT da ficha abortava tudo).
    if exists (
      select 1 from public.conversations c
       where c.organization_id = p_organization_id and c.contact_id = p_contact_id
         and not public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id)
    ) then
      raise exception using errcode = '42501', message = 'conversa_fora_do_alcance';
    end if;
    -- A mensagem do contato pode estar numa conversa de OUTRO contato (fusão, grupo): a
    -- visibilidade se mede pela conversa de cada mensagem que vai sair, não só pelas do contato.
    if exists (
      select 1 from public.messages m
        join public.conversations c on c.id = m.conversation_id
       where m.contact_id = p_contact_id and m.organization_id = p_organization_id
         and not public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id)
    ) then
      raise exception using errcode = '42501', message = 'conversa_fora_do_alcance';
    end if;
  end if;

  delete from public.messages where contact_id = p_contact_id and organization_id = p_organization_id;
  delete from public.conversations where contact_id = p_contact_id and organization_id = p_organization_id;
  delete from public.contacts where id = p_contact_id and organization_id = p_organization_id;
  return found;
end;
$$;

revoke execute on function public.fn_apagar_contato_com_historico(uuid, uuid) from public, anon;
grant execute on function public.fn_apagar_contato_com_historico(uuid, uuid) to authenticated, service_role;

comment on function public.fn_apagar_contato_com_historico(uuid, uuid) is
  'Apaga o contato com mensagens e conversas numa transação. SECURITY DEFINER desde a 1269 (a sessão não tem DELETE em messages): com sessão exige organização da sessão, papel agent (ou platform admin full), MFA provada, suporte com escrita e toda conversa do contato visível; fora disso devolve false (404) ou recusa 42501.';

create or replace function public.fn_excluir_contatos_em_lote(
  p_organization_id uuid,
  p_contact_ids uuid[]
)
returns uuid[]
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_alvo uuid[];
  v_apagados uuid[];
begin
  if auth.uid() is not null then
    if p_organization_id is null
       or p_organization_id not in (select public.fn_user_org_ids())
       or not public.fn_role_at_least(p_organization_id, 'manager') then
      raise exception using errcode = '42501', message = 'insufficient_role';
    end if;
    if not public.fn_session_mfa_proven() then
      return '{}'::uuid[];
    end if;
    if not public.fn_support_write_allowed(p_organization_id) then
      raise exception using errcode = '42501', message = 'support_readonly';
    end if;
  end if;

  if p_organization_id is null or p_contact_ids is null or cardinality(p_contact_ids) = 0 then
    return '{}'::uuid[];
  end if;
  if cardinality(p_contact_ids) > 100 then
    raise exception using errcode = '22023', message = 'lote_grande_demais';
  end if;

  select coalesce(array_agg(c.id), '{}'::uuid[]) into v_alvo
    from public.contacts c
   where c.organization_id = p_organization_id
     and c.id = any (p_contact_ids)
     and c.is_merged_into is null
     and c.is_anonymized = false
     and not exists (
       select 1 from public.calendar_appointments a
        where a.contact_id = c.id and a.organization_id = p_organization_id
     )
     -- 1019: negócio em aberto barra a ficha (o gatilho recusaria e abortaria o bloco inteiro).
     and not exists (
       select 1 from public.crm_leads l
        where l.contact_id = c.id and l.organization_id = p_organization_id and l.status = 'open'
     );
  if cardinality(v_alvo) = 0 then
    return '{}'::uuid[];
  end if;

  -- O que a RLS dava: conversa fora do alcance de quem pede não sai por ele.
  if auth.uid() is not null and exists (
    select 1 from public.conversations c
     where c.organization_id = p_organization_id and c.contact_id = any (v_alvo)
       and not public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id)
  ) then
    raise exception using errcode = '42501', message = 'conversa_fora_do_alcance';
  end if;
  -- E pela conversa de cada mensagem que vai sair (pode ser conversa de outro contato).
  if auth.uid() is not null and exists (
    select 1 from public.messages m
      join public.conversations c on c.id = m.conversation_id
     where m.contact_id = any (v_alvo) and m.organization_id = p_organization_id
       and not public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id)
  ) then
    raise exception using errcode = '42501', message = 'conversa_fora_do_alcance';
  end if;

  delete from public.messages
   where organization_id = p_organization_id and contact_id = any (v_alvo);
  delete from public.conversations
   where organization_id = p_organization_id and contact_id = any (v_alvo);

  with d as (
    delete from public.contacts
     where organization_id = p_organization_id and id = any (v_alvo)
    returning id
  )
  select coalesce(array_agg(id), '{}'::uuid[]) into v_apagados from d;

  if cardinality(v_apagados) <> cardinality(v_alvo) then
    raise exception using errcode = 'P0001', message = 'lote_nao_apagou_tudo';
  end if;

  return v_apagados;
end;
$$;

revoke execute on function public.fn_excluir_contatos_em_lote(uuid, uuid[]) from public, anon;
grant execute on function public.fn_excluir_contatos_em_lote(uuid, uuid[]) to authenticated, service_role;

comment on function public.fn_excluir_contatos_em_lote(uuid, uuid[]) is
  'Exclui até 100 contatos vivos de uma organização (mensagens, conversas e ficha) numa só transação: tudo-ou-nada. SECURITY DEFINER desde a 1269 (a sessão não tem DELETE em messages): com sessão exige organização da sessão, piso manager, MFA provada, suporte com escrita e conversas visíveis. Deixa de fora contato com compromisso na agenda, com negócio em aberto (1019), anonimizado e lápide de fusão. Devolve os ids apagados.';

reset lock_timeout;

notify pgrst, 'reload schema';
