-- manifest: contato pessoal escondido sem limite de quantidade (oficial #6473): campos calculados `contato_pessoal(conversations | crm_leads | voice_calls)` no lugar da lista de ids na URL, que era cortada em cerca de 135; `fn_inbox_contagens` passa a excluir o pessoal sozinha.
--
-- 1290: O defeito. A exclusão viajava como `contact_id not.in.(...)`, com a lista cortada pelo tamanho da URL.
-- Acima do corte, conversa, negócio e chamada de contato pessoal voltavam a aparecer para a equipe. E
-- negócio ou chamada SEM contato sumia da lista quando a empresa tinha qualquer contato pessoal
-- (`NULL not in (...)` é NULL; oficial #6008).
--
-- A correção. Campo calculado do PostgREST, no molde de `comando_da_conversa`: `contato_pessoal=eq.false`.
-- Só o filtro muda; nenhuma política de RLS muda, e a regra é a mesma de hoje (pessoal não aparece para
-- ninguém nas listas de trabalho). A aba "Pessoal" com dono do oficial não existe aqui e não veio.
--
-- Segurança. SECURITY DEFINER, para a marca ser lida igual com qualquer client. Devolve só um booleano
-- da própria linha. Responde a verdade ao servidor (`service_role`, conexão direta), a membro ativo da
-- organização da linha e a administrador da plataforma (o suporte incluído), e só se a linha recebida
-- existe com o mesmo id, organização e contato: linha montada à mão no /rpc não serve de sonda. Nos
-- outros casos falha FECHADO (`true`, esconde).
--
-- `fn_inbox_contagens` mantém a assinatura, com `p_pessoais` ainda aceito: o app anterior continua
-- funcionando com o banco novo, sem função removida nem sobrecarga ambígua.
--
-- Sem índice novo: a busca é pela chave primária de `contacts`, e `idx_contacts_org_personal` já existe.
-- Desfazer: voltar o app ANTES, depois drop das três funções e a definição 1234 de `fn_inbox_contagens`.
-- Prova: tests/invariants/contato-pessoal-campo-calculado.test.ts e contagens-em-uma-passada.test.ts.

create or replace function public.contato_pessoal(c public.conversations)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public, pg_temp
as $$
  select case
    when exists (select 1 from public.conversations x
                  where x.id = c.id and x.organization_id = c.organization_id
                    and x.contact_id is not distinct from c.contact_id)
     and (current_setting('role') in ('none', 'service_role')
      or exists (select 1 from public.user_organizations u
                  where u.user_id = auth.uid() and u.organization_id = c.organization_id
                    and u.revoked_at is null)
      or public.fn_is_platform_admin())
    then coalesce((select k.is_personal from public.contacts k
                    where k.id = c.contact_id and k.organization_id = c.organization_id), false)
    else true
  end
$$;

comment on function public.contato_pessoal(public.conversations) is
  'Campo calculado do PostgREST: o contato da conversa é pessoal? Linha sem contato vira false (continua aparecendo). Esconde o pessoal sem lista de ids na URL.';

revoke execute on function public.contato_pessoal(public.conversations) from public, anon;
grant  execute on function public.contato_pessoal(public.conversations) to authenticated, service_role;

create or replace function public.contato_pessoal(l public.crm_leads)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public, pg_temp
as $$
  select case
    when exists (select 1 from public.crm_leads x
                  where x.id = l.id and x.organization_id = l.organization_id
                    and x.contact_id is not distinct from l.contact_id)
     and (current_setting('role') in ('none', 'service_role')
      or exists (select 1 from public.user_organizations u
                  where u.user_id = auth.uid() and u.organization_id = l.organization_id
                    and u.revoked_at is null)
      or public.fn_is_platform_admin())
    then coalesce((select k.is_personal from public.contacts k
                    where k.id = l.contact_id and k.organization_id = l.organization_id), false)
    else true
  end
$$;

comment on function public.contato_pessoal(public.crm_leads) is
  'Campo calculado do PostgREST: o contato do negócio é pessoal? Linha sem contato vira false (continua aparecendo). Esconde o pessoal sem lista de ids na URL.';

revoke execute on function public.contato_pessoal(public.crm_leads) from public, anon;
grant  execute on function public.contato_pessoal(public.crm_leads) to authenticated, service_role;

create or replace function public.contato_pessoal(v public.voice_calls)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public, pg_temp
as $$
  select case
    when exists (select 1 from public.voice_calls x
                  where x.id = v.id and x.organization_id = v.organization_id
                    and x.contact_id is not distinct from v.contact_id)
     and (current_setting('role') in ('none', 'service_role')
      or exists (select 1 from public.user_organizations u
                  where u.user_id = auth.uid() and u.organization_id = v.organization_id
                    and u.revoked_at is null)
      or public.fn_is_platform_admin())
    then coalesce((select k.is_personal from public.contacts k
                    where k.id = v.contact_id and k.organization_id = v.organization_id), false)
    else true
  end
$$;

comment on function public.contato_pessoal(public.voice_calls) is
  'Campo calculado do PostgREST: o contato da chamada é pessoal? Linha sem contato vira false (continua aparecendo). Esconde o pessoal sem lista de ids na URL.';

revoke execute on function public.contato_pessoal(public.voice_calls) from public, anon;
grant  execute on function public.contato_pessoal(public.voice_calls) to authenticated, service_role;

create or replace function public.fn_inbox_contagens(
  p_org uuid,
  p_canal uuid default null,
  p_atendente uuid default null,
  p_aguardando boolean default false,
  p_so_nao_lidas boolean default false,
  p_usuario uuid default null,
  p_participadas uuid[] default '{}',
  p_comandos text[] default '{}',
  p_terminais text[] default '{closed,archived}',
  p_desativados uuid[] default '{}',
  p_pessoais uuid[] default '{}'
) returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
with base as materialized (
  select
    c.status,
    (p_atendente is null or c.assigned_to_user_id = p_atendente) as do_atendente,
    ((p_usuario is not null and c.assigned_to_user_id = p_usuario)
      or c.id = any(p_participadas)) as minha,
    public.comando_da_conversa(c) as comando
  from public.conversations c
  where c.organization_id = p_org
    and (p_canal is null or c.channel_session_id = p_canal)
    and (not p_aguardando or (c.awaiting_reply is true and c.is_group is false))
    and (not p_so_nao_lidas or c.unread_count_for_assignee > 0)
    and not (c.channel_session_id = any(p_desativados))
    and not (c.contact_id = any(p_pessoais))
    -- 1290: o pessoal é decidido aqui, sem a lista de ids que a rota cortava. Subconsulta sem
    -- correlação (uma leitura por chamada) em vez de `contato_pessoal(c)` por linha: esta varredura
    -- passa pela organização inteira a cada 30 s. A RLS de `contacts` é por organização, então quem
    -- vê a conversa vê a marca do contato.
    and (c.contact_id is null or c.contact_id not in (
      select k.id from public.contacts k where k.organization_id = p_org and k.is_personal))
)
select jsonb_build_object(
  'fila', count(*) filter (where b.do_atendente and b.comando = any(p_comandos)),
  'automatico', count(*) filter (where b.do_atendente and b.comando = 'automatico'),
  'mine', count(*) filter (where b.minha and not (b.status = any(p_terminais))),
  'all', count(*) filter (where b.do_atendente),
  'closed', count(*) filter (where b.do_atendente and b.status = 'closed'),
  'archived', count(*) filter (where b.do_atendente and b.status = 'archived')
)
from base b;
$$;

revoke execute on function public.fn_inbox_contagens(uuid, uuid, uuid, boolean, boolean, uuid, uuid[], text[], text[], uuid[], uuid[]) from public, anon;
grant execute on function public.fn_inbox_contagens(uuid, uuid, uuid, boolean, boolean, uuid, uuid[], text[], text[], uuid[], uuid[]) to authenticated, service_role;

notify pgrst, 'reload schema';
