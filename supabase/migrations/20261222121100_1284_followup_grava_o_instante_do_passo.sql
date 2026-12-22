-- manifest: `fn_followup_patch` passa a gravar o `updated_at` que o motor já enviava em todo passo da inscrição (oficial #6568): o valor era descartado, a coluna ficava parada, e uma mensagem do cliente ANTERIOR à espera encerrava a espera (`acordarPorInbound` compara o `sent_at` com ela). Patch sem a chave, ou com ela nula, mantém o valor atual, e o valor nunca anda para trás (`greatest`). `vars` segue como na 0986. Só a função muda, com `pg_temp` no fim do search_path (regra da 1008)
--
-- 1284. O motor monta cada patch com `updated_at` = instante do passo (`applyResult` em
-- lib/followup/engine.ts e `applyStep` em lib/followup/turn-bridge.ts), e o UPDATE desta função não
-- listava a coluna: o valor sumia sem erro. Quem lê o piso da espera por ela (`acordarPorInbound` em
-- lib/followup/reactivity.ts, `aplicarTextoAosEnrollmentsEmEspera` em lib/followup/aplicar-inbound.ts)
-- deixava passar a mensagem que chegou antes de a espera começar, e o próximo passo saía na hora.
--
-- Corpo da 0986 com uma coluna a mais no UPDATE. `greatest` ignora nulo no Postgres: quem não envia a
-- chave (o wake por mensagem não envia, de propósito) herda o valor atual, e um processo com o relógio
-- atrás do banco não desfaz o `now()` que o claim acabou de gravar.
--
-- Idempotente: `create or replace`; revoke/grant repetíveis. Sem BEGIN/COMMIT.

create or replace function public.fn_followup_patch(p_org uuid,p_id uuid,p_revision bigint,p_patch jsonb)
returns bigint language plpgsql security definer set search_path=public, pg_temp as $$
declare current public.followup_enrollments; patched public.followup_enrollments; contact uuid;
begin
 select contact_id into contact from public.followup_enrollments where id=p_id and organization_id=p_org;
 if not found then raise exception 'followup_stale' using errcode='P0001'; end if;
 perform public.fn_service_lock(p_org,contact);
 select * into current from public.followup_enrollments where id=p_id and organization_id=p_org for update;
 if current.contact_id is distinct from contact or current.revision is distinct from p_revision then raise exception 'followup_stale' using errcode='P0001'; end if;
 if p_patch->>'status' in ('active','waiting_reply') and current.appointment_revision is not null and not public.fn_appointment_enrollment_current(p_org,p_id,current.current_node_id) then raise exception 'followup_stale' using errcode='P0001'; end if;
 select * into patched from jsonb_populate_record(current,p_patch);
 update public.followup_enrollments set status=patched.status,current_node_id=patched.current_node_id,next_eval_at=patched.next_eval_at,
  claimed_until=patched.claimed_until,attempts=patched.attempts,last_error=patched.last_error,steps_taken=patched.steps_taken,
  outcome=patched.outcome,cancel_reason=patched.cancel_reason,completed_at=patched.completed_at,timing_plan=patched.timing_plan,
  vars=coalesce(patched.vars,current.vars),
  updated_at=greatest(current.updated_at,patched.updated_at)
 where organization_id=p_org and id=p_id returning revision into p_revision;
 return p_revision;
end; $$;
revoke all on function public.fn_followup_patch(uuid,uuid,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.fn_followup_patch(uuid,uuid,bigint,jsonb) to service_role;
