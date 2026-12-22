-- manifest: juntar fichas durante o envio do convite não derruba mais a edição do compromisso: `fn_meet_delivery_settle` pega o mutex do contato do job e o do compromisso antes das linhas, em ordem de id, e reconfere o contato do compromisso (`service_contact_changed`, 40001; oficial #6025).
--
-- 1292: A função lia o contato do job sem trava. Com uma fusão de fichas aberta, pegava o mutex da ficha
-- absorvida enquanto o compromisso já era da que fica; ao gravar, o gatilho de entrega pedia o mutex
-- certo com a linha na mão, e o banco derrubava uma das duas operações.
--
-- Corpo: a nossa última definição, sem o motivo `fora_da_lista_de_teste` do oficial, que não temos.
-- Assinatura, grants e retorno não mudam. Desfazer: reaplicar a definição anterior.
-- Prova: tests/invariants/fusao-trava-o-contato-de-antes.test.ts.

create or replace function public.fn_meet_delivery_settle(p_org uuid,p_job uuid,p_worker text,p_acquired_at timestamptz,p_state text,p_retry_at timestamptz default null)
returns boolean language plpgsql security definer set search_path=public, pg_temp as $$
declare j public.job_queue; a public.calendar_appointments; contact uuid; appt_id text; appt_contact uuid; lock_contact uuid; current_intent boolean; reason text;
begin
 select contact_id,payload->>'appointment_id' into contact,appt_id from public.job_queue where organization_id=p_org and id=p_job;
 if contact is null then return false;end if;
 -- Oficial #6025: o update do compromisso, lá embaixo, dispara `trg_meet_delivery_enqueue`, que pede o
 -- mutex do contato DO COMPROMISSO. Ele pode não ser o do job: a fusão de fichas deixa o job `running`
 -- na ficha absorvida quando a que fica também tem um (índice de um running por contato) e leva o
 -- compromisso para a que fica. Pedir esse mutex depois de travar a linha é a ordem inversa (40P01 com
 -- quem edita o compromisso). Então os mutexes dos DOIS contatos vêm antes das linhas, em ordem de id.
 select contact_id into appt_contact from public.calendar_appointments where organization_id=p_org and id::text=appt_id;
 for lock_contact in select distinct c from unnest(array[contact,appt_contact]) c where c is not null order by c loop
  perform public.fn_service_lock(p_org,lock_contact);
 end loop;
 -- Os contatos foram lidos SEM trava: relê o do compromisso ANTES de travar qualquer linha. Conferir só
 -- depois da linha seria esperar por ela com o job na mão, e quem cancela o compromisso trava o
 -- compromisso e depois o job.
 if (select x.contact_id from public.calendar_appointments x where x.organization_id=p_org and x.id::text=appt_id) is distinct from appt_contact
 then raise exception 'service_contact_changed' using errcode='40001';end if;
 select * into j from public.job_queue where organization_id=p_org and id=p_job for update;
 if not found or j.kind<>'transactional_delivery' or j.status<>'running' or j.locked_by is distinct from p_worker or j.locked_at is distinct from p_acquired_at then return false;end if;
 select * into a from public.calendar_appointments where organization_id=p_org and id::text=j.payload->>'appointment_id' for update;
 -- E de novo depois da linha: um usuário logado troca o contato de um compromisso comum direto pela
 -- API, sem o mutex do contato antigo, e esperamos a linha dele.
 if found and a.contact_id is distinct from appt_contact then raise exception 'service_contact_changed' using errcode='40001';end if;
 current_intent:=a.meeting_delivery_job_id=j.id and a.meeting_delivery->>'generation'=j.payload->>'delivery_generation';
 if p_state like 'blocked:%' then
  reason:=substring(p_state from 9);
  if reason not in ('opt_out','lgpd','channel','access_or_stale','force_human','conversa_silenciada','conversa_de_humano','sem_autorizacao','autorizacao_expirada','ai_opt_out','limits','guardrail') then raise exception 'meet_reason_invalid' using errcode='22023';end if;
  p_state:='blocked';
 end if;
 if p_state not in ('sent','queued','retry','failed','blocked','stale') then raise exception 'meet_state_invalid' using errcode='22023';end if;
 if p_state in ('sent','queued','retry') and not public.fn_meet_delivery_current(p_org,p_job,p_worker,p_acquired_at) then p_state:='stale';end if;
 if p_state='sent' and not exists(select 1 from public.send_ledger where organization_id=p_org and job_id=p_job and seq=1 and status='accepted') then raise exception 'meet_delivery_not_accepted' using errcode='PT409';end if;
 if p_state='retry' and j.attempts>=j.max_attempts then p_state:='failed';end if;
 if p_state in ('queued','retry') then
  update public.job_queue set status='pending',locked_by=null,locked_at=null,attempts=case when p_state='queued' then greatest(0,attempts-1) else attempts end,run_after=coalesce(p_retry_at,now()+interval '1 minute'),last_error='meet_delivery_waiting' where id=p_job and organization_id=p_org;
 else
  update public.job_queue set status=case when p_state='sent' then 'done' else 'failed' end,locked_by=null,locked_at=null,last_error=case when p_state='sent' then null else coalesce(reason,'meet_delivery_'||p_state) end where id=p_job and organization_id=p_org;
  if current_intent then
   update public.calendar_appointments set meeting_delivery=meeting_delivery||jsonb_build_object('state',p_state,'error',case when p_state='sent' then null else coalesce(reason,'meet_delivery_'||p_state) end,'settled_at',now()) where id=a.id and organization_id=p_org;
   if p_state<>'sent' then perform public.fn_meet_notice(p_org,a.id,p_state);
   else update public.agent_inbox_items set status='resolved',resolved_at=now() where organization_id=p_org and ref_kind='appointment' and ref_id=a.id and kind='other' and status='open';end if;
  end if;
 end if;
 return true;
end;$$;
revoke all on function public.fn_meet_delivery_settle(uuid,uuid,text,timestamptz,text,timestamptz) from public,anon,authenticated;
grant execute on function public.fn_meet_delivery_settle(uuid,uuid,text,timestamptz,text,timestamptz) to service_role;
