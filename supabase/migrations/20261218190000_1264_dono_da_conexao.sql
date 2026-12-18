-- manifest: channel_sessions ganha owner_user_id (a DONA do número, separada da lista de distribuição channel_routing_responsibles); só admin grava, pela RPC fn_definir_dono_da_conexao (admin + MFA + suporte), e a dona tem de ser membro ativo (agent/manager/admin); revogar a dona ou rebaixá-la a leitora zera o dono. É o que deixa a atendente reconectar o PRÓPRIO número caído em "Minha conexão"
--
-- Por que não reusar channel_routing_responsibles: aquela é a lista de quem RECEBE as conversas do
-- número, pode ter várias pessoas, e gerente a edita. Dar a ela o poder de reparear um número
-- deixaria uma atendente da lista deslogar um número que está funcionando e pareá-lo no próprio
-- celular, e um gerente se colocar na lista para ganhar um poder que é de admin. Dono é outro fato:
-- uma pessoa só, escolhida por admin.
--
-- Defesa em profundidade: a escrita normal é a RPC; o gatilho de validação vale para qualquer
-- caminho (inclusive o UPDATE direto de um admin pela REST), e recusa dona que não é membro ativo.

alter table public.channel_sessions
  add column if not exists owner_user_id uuid null references auth.users(id) on delete set null;

comment on column public.channel_sessions.owner_user_id is
  'A DONA do número: a pessoa que pode reconectá-lo quando cai, em "Minha conexão". Só admin grava (fn_definir_dono_da_conexao). Diferente da lista de distribuição (channel_routing_responsibles). Migration 1264.';

create index if not exists channel_sessions_org_owner
  on public.channel_sessions (organization_id, owner_user_id)
  where owner_user_id is not null;
-- `channel_sessions` só tem SELECT por coluna para `authenticated` (0998, que esconde o
-- `webhook_path_token`): coluna nova nasce sem leitura num banco que já passou pela 0998. A guarda de
-- "Minha conexão" lê `owner_user_id` com a sessão da pessoa, então a leitura é concedida aqui.
grant select (owner_user_id) on public.channel_sessions to authenticated;

-- Dono que deixou de ser membro ativo antes desta migration (ou gravado à mão) não sobrevive.
update public.channel_sessions cs
   set owner_user_id = null
 where cs.owner_user_id is not null
   and not exists (
     select 1 from public.user_organizations uo
      where uo.organization_id = cs.organization_id
        and uo.user_id = cs.owner_user_id
        and uo.revoked_at is null
        and uo.role in ('agent', 'manager', 'admin'));

-- Validação em qualquer caminho de escrita.
create or replace function public.fn_dono_da_conexao_valido()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.owner_user_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.owner_user_id is not distinct from old.owner_user_id
     and new.organization_id = old.organization_id then
    return new;
  end if;
  if not exists (
    select 1 from public.user_organizations uo
     where uo.organization_id = new.organization_id
       and uo.user_id = new.owner_user_id
       and uo.revoked_at is null
       and uo.role in ('agent', 'manager', 'admin')) then
    raise exception 'channel_owner_not_member' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.fn_dono_da_conexao_valido() from public, anon, authenticated;

drop trigger if exists trg_dono_da_conexao_valido on public.channel_sessions;
create trigger trg_dono_da_conexao_valido
  before insert or update of owner_user_id, organization_id on public.channel_sessions
  for each row execute function public.fn_dono_da_conexao_valido();

-- Revogada ou rebaixada a leitora: deixa de ser dona (mesmo desenho de fn_routing_member_revoked;
-- revogar é UPDATE, e o ON DELETE SET NULL da FK não dispara).
create or replace function public.fn_dono_da_conexao_revogado()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    update public.channel_sessions set owner_user_id = null
     where organization_id = old.organization_id and owner_user_id = old.user_id;
    return old;
  end if;
  if new.revoked_at is not null or new.role not in ('agent', 'manager', 'admin') then
    update public.channel_sessions set owner_user_id = null
     where organization_id = new.organization_id and owner_user_id = new.user_id;
  end if;
  return new;
end;
$$;
revoke all on function public.fn_dono_da_conexao_revogado() from public, anon, authenticated;

drop trigger if exists trg_dono_da_conexao_revogado on public.user_organizations;
create trigger trg_dono_da_conexao_revogado
  after update of revoked_at, role on public.user_organizations
  for each row when (old.revoked_at is distinct from new.revoked_at or old.role is distinct from new.role)
  execute function public.fn_dono_da_conexao_revogado();
drop trigger if exists trg_dono_da_conexao_removido on public.user_organizations;
create trigger trg_dono_da_conexao_removido
  after delete on public.user_organizations
  for each row execute function public.fn_dono_da_conexao_revogado();

-- A escrita humana: só admin, com a verificação em duas etapas provada e fora de acompanhamento
-- somente leitura. `p_user` nulo tira a dona.
create or replace function public.fn_definir_dono_da_conexao(p_org uuid, p_channel uuid, p_user uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_anterior uuid;
begin
  if auth.uid() is null or not public.fn_role_at_least(p_org, 'admin')
     or not public.fn_support_write_allowed(p_org) then
    raise exception 'channel_owner_forbidden' using errcode = '42501';
  end if;
  if not public.fn_session_mfa_proven() then
    raise exception 'channel_owner_mfa_required' using errcode = '42501';
  end if;
  select owner_user_id into v_anterior from public.channel_sessions
   where organization_id = p_org and id = p_channel and archived_at is null
   for update;
  if not found then raise exception 'channel_owner_channel_not_found' using errcode = 'P0002'; end if;
  if p_user is not null and not exists (
    select 1 from public.user_organizations
     where organization_id = p_org and user_id = p_user
       and revoked_at is null and role in ('agent', 'manager', 'admin')) then
    raise exception 'channel_owner_not_member' using errcode = '22023';
  end if;
  update public.channel_sessions set owner_user_id = p_user
   where organization_id = p_org and id = p_channel;
  return jsonb_build_object('channel_session_id', p_channel, 'owner_user_id', p_user,
                            'anterior', v_anterior);
end;
$$;
revoke execute on function public.fn_definir_dono_da_conexao(uuid, uuid, uuid) from public, anon;
grant execute on function public.fn_definir_dono_da_conexao(uuid, uuid, uuid) to authenticated;
