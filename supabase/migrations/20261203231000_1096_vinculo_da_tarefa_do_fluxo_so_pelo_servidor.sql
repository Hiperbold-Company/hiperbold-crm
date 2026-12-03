-- manifest: O vínculo da tarefa com o fluxo (`crm_tasks.followup_enrollment_id`/`followup_node_id`, 1087) só é gravado pelo servidor: gatilho invoker `trg_crm_tasks_vinculo_do_fluxo_so_pelo_servidor` recusa (42501) à sessão do PostgREST inserir os dois preenchidos ou mudá-los — um agente travaria a condição «a tarefa foi concluída» com uma tarefa `done` forjada; o gatilho de vínculos (0938/1055) passa a exigir execução da MESMA organização; índice pelo campo para o `on delete set null`. Prova em `tests/invariants/vinculo-da-tarefa-do-fluxo-so-pelo-servidor.test.ts`.
-- 1096 — O vínculo da tarefa do fluxo só é gravado pelo servidor (fork Hiperbold).
--
-- O defeito. A 1087 criou as duas colunas, e `crm_tasks` tem GRANT de INSERT/UPDATE para `authenticated`
-- na tabela inteira; a policy `crm_tasks_write` aceita o agente. Pela REST, um agente inseria uma tarefa
-- apontando para uma execução de fluxo, com `status = 'done'` e `created_at` no futuro: como a condição
-- `task_status` lê a tarefa MAIS RECENTE do nó (`statusDasTarefasPorNo`), a forjada venceria toda tarefa
-- real e travaria a resposta. E o FK aceitava execução de outra organização.
--
-- Por gatilho e não por REVOKE de coluna: o GRANT de tabela já deu o INSERT/UPDATE, e revogar uma coluna
-- sozinha não tira o que o grant de tabela deu (mesmo motivo da 0914, 0953 e 1080).
--
-- (a) fica na `security definer` de vínculos (lê `followup_enrollments` de qualquer organização para
-- recusar); (b) fica numa função À PARTE, invoker: dentro de uma definer `current_user` é o dono, e a
-- trava por `current_user` nunca dispararia.
--
-- No baseline: apêndice idêntico, logo depois do bloco da 1087 e antes da VARREDURA anon.

-- (a) O gatilho de vínculos (0938, 1055) passa a conferir `followup_enrollment_id`: a execução tem de
-- ser da MESMA organização da tarefa. Parte da última definição (a da 1055, com `recurrence_source_id`).
-- Só no insert ou quando o campo (ou a organização) muda, como os demais. O `on delete set null` do FK
-- grava nulo, e nulo não é conferido.
create or replace function public.fn_crm_tasks_vinculos_da_organizacao()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.lead_id is not null
     and (tg_op = 'INSERT' or new.lead_id is distinct from old.lead_id or new.organization_id is distinct from old.organization_id)
     and exists (
       select 1 from public.crm_leads p
        where p.id = new.lead_id
          and p.organization_id is distinct from new.organization_id
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;

  if new.contact_id is not null
     and (tg_op = 'INSERT' or new.contact_id is distinct from old.contact_id or new.organization_id is distinct from old.organization_id)
     and exists (
       select 1 from public.contacts p
        where p.id = new.contact_id
          and p.organization_id is distinct from new.organization_id
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;

  if new.assigned_to is not null
     and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to or new.organization_id is distinct from old.organization_id)
     and not exists (
       select 1 from public.user_organizations uo
        where uo.user_id = new.assigned_to
          and uo.organization_id = new.organization_id
          and uo.revoked_at is null
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;

  if new.recurrence_source_id is not null
     and (tg_op = 'INSERT' or new.recurrence_source_id is distinct from old.recurrence_source_id or new.organization_id is distinct from old.organization_id)
     and not exists (
       select 1 from public.crm_tasks s
        where s.id = new.recurrence_source_id
          and s.organization_id = new.organization_id
          and s.recurrence is not null
          and s.recurrence_source_id is null
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;

  if new.followup_enrollment_id is not null
     and (tg_op = 'INSERT' or new.followup_enrollment_id is distinct from old.followup_enrollment_id or new.organization_id is distinct from old.organization_id)
     and not exists (
       select 1 from public.followup_enrollments fe
        where fe.id = new.followup_enrollment_id
          and fe.organization_id = new.organization_id
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_crm_tasks_vinculos_da_organizacao() from public, anon, authenticated;

do $hb_1096_vinculos$
begin
 perform set_config('lock_timeout','3s',true);
 drop trigger if exists trg_crm_tasks_vinculos_da_organizacao on public.crm_tasks;
 create trigger trg_crm_tasks_vinculos_da_organizacao
   before insert or update of lead_id, contact_id, assigned_to, organization_id, recurrence_source_id, followup_enrollment_id on public.crm_tasks
   for each row execute function public.fn_crm_tasks_vinculos_da_organizacao();
end
$hb_1096_vinculos$;

-- (b) O vínculo com o fluxo só é gravado pelo SERVIDOR. SECURITY INVOKER de propósito (como a 1080):
-- o critério é `current_user`, que é `authenticated`/`anon` só na sessão do PostgREST. O servidor
-- grava pela conexão direta (`lib/tarefas/criar-tarefa.ts`, pela porta `lib/db`) e o `service_role`
-- passa. INSERT: os dois campos têm de vir nulos. UPDATE: não podem mudar (reenviar o mesmo valor
-- passa). O `on delete set null` do FK roda como dono da tabela e também passa.
create or replace function public.fn_crm_tasks_vinculo_do_fluxo_so_pelo_servidor()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.followup_enrollment_id is not null or new.followup_node_id is not null then
      raise exception 'o vínculo da tarefa com o fluxo só pode ser gravado pelo servidor' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.followup_enrollment_id is distinct from old.followup_enrollment_id
     or new.followup_node_id is distinct from old.followup_node_id then
    raise exception 'o vínculo da tarefa com o fluxo só pode ser gravado pelo servidor' using errcode = '42501';
  end if;

  return new;
end;
$$;

comment on function public.fn_crm_tasks_vinculo_do_fluxo_so_pelo_servidor() is
  '1096: recusa à sessão do PostgREST (current_user anon/authenticated) inserir crm_tasks com followup_enrollment_id ou followup_node_id preenchido, e mudar qualquer um dos dois. SECURITY INVOKER de propósito: service_role e a conexão direta passam. errcode 42501, mensagem fixa.';

revoke execute on function public.fn_crm_tasks_vinculo_do_fluxo_so_pelo_servidor() from public, anon, authenticated;

drop trigger if exists trg_crm_tasks_vinculo_do_fluxo_so_pelo_servidor on public.crm_tasks;
create trigger trg_crm_tasks_vinculo_do_fluxo_so_pelo_servidor
  before insert or update of followup_enrollment_id, followup_node_id
  on public.crm_tasks
  for each row
  execute function public.fn_crm_tasks_vinculo_do_fluxo_so_pelo_servidor();

-- O `on delete set null` do FK procura as tarefas pela execução apagada: sem índice que COMECE pelo
-- campo, cada execução apagada varre `crm_tasks`. O índice da 1087 começa por `organization_id`.
create index if not exists crm_tasks_followup_enrollment_id_idx
  on public.crm_tasks (followup_enrollment_id)
  where followup_enrollment_id is not null;
