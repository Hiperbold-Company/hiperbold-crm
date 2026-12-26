-- manifest: **Aviso da Central segue o que ele aponta.** O aviso endereçado a uma pessoa é lido só por ela. O aviso de um cliente (conversa, caso, proposta, negócio, contato, compromisso, tarefa, acompanhamento) é lido pelo atendente que alcança aquele cliente; os avisos da empresa (conexão, agente, orçamento, plano, cobrança, filas) seguem à vista da equipe. Gerente, administrador e observador continuam vendo tudo o que não é endereçado a outra pessoa.
--
-- Adaptação de parte da migration 9793 do oficial. PODE SER APLICADA COM O CÓDIGO ANTERIOR (2.35.5) NO AR: ele lê
-- a Central com o servidor, então na tela o recorte só passa a valer com o código novo. O código novo depende
-- desta migration para recortar.
-- Tipo de aviso novo: classifique na policy desta migration (o que ela não conhece é de gerente ou acima).

-- Diz SÓ se o que o aviso aponta ainda existe na organização, para separar "não está à vista de quem lê" de "já
-- foi apagado": o aviso do que foi apagado continua na lista, para alguém poder resolvê-lo. Quem não é da
-- organização recebe `true`, que não abre nada. `ficha_do_contato` não é tipo de aviso: pergunta se o contato tem
-- negócio ou conversa.
create or replace function public.fn_aviso_aponta_para_algo_que_existe(
  p_org uuid,
  p_ref_kind text,
  p_ref_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_existe boolean := false;
begin
  -- plpgsql, e não sql: guarda o plano entre as chamadas, e a policy chama uma vez por aviso não alcançado. Quem lê
  -- é conferido só no fim: o caso comum é a ficha existir, e aí a resposta é a mesma para todos.
  case
    when p_ref_kind = 'conversation' then
      v_existe := exists (select 1 from public.conversations c where c.id = p_ref_id and c.organization_id = p_org);
    when p_ref_kind = 'agent_case' then
      v_existe := exists (select 1 from public.agent_cases k where k.id = p_ref_id and k.organization_id = p_org);
    when p_ref_kind = 'proposal' then
      v_existe := exists (select 1 from public.crm_proposals p where p.id = p_ref_id and p.organization_id = p_org);
    when p_ref_kind = 'lead' then
      v_existe := exists (select 1 from public.crm_leads l where l.id = p_ref_id and l.organization_id = p_org);
    when p_ref_kind = 'followup_enrollment' then
      v_existe := exists (select 1 from public.followup_enrollments e where e.id = p_ref_id and e.organization_id = p_org);
    when p_ref_kind = 'appointment' then
      v_existe := exists (select 1 from public.calendar_appointments a where a.id = p_ref_id and a.organization_id = p_org);
    when p_ref_kind = 'task' then
      v_existe := exists (select 1 from public.crm_tasks t where t.id = p_ref_id and t.organization_id = p_org);
    when p_ref_kind = 'ficha_do_contato' then
      v_existe := exists (select 1 from public.conversations c where c.contact_id = p_ref_id and c.organization_id = p_org)
        or exists (select 1 from public.crm_leads l where l.contact_id = p_ref_id and l.organization_id = p_org);
    else
      null;
  end case;
  return v_existe or p_org not in (select public.fn_user_org_ids());
end
$$;
revoke execute on function public.fn_aviso_aponta_para_algo_que_existe(uuid, text, uuid) from public, anon;
grant  execute on function public.fn_aviso_aponta_para_algo_que_existe(uuid, text, uuid) to authenticated, service_role;

-- A policy. Quem vê a organização inteira sai na segunda condição; para os demais (o atendente):
--   . avisos da EMPRESA são de toda a equipe (lista explícita, vigiada pelo invariante desta migration);
--   . avisos de um CLIENTE seguem a ficha apontada, com a RLS dela. Contato e acompanhamento seguem o negócio ou a
--     conversa do contato; sem nenhum dos dois, basta o contato;
--   . o destinatário recebe o aviso dele mesmo quando a ficha não está à sua vista, menos conversa, caso e proposta;
--   . o que aponta para algo apagado continua na lista;
--   . tipo desconhecido é de gerente ou acima.
-- `jailbreak_escalation` e `lgpd_escalation` guardam o id do CONTATO.
-- A busca da ficha fica na policy, e não numa função por aviso, por custo: assim o escopo de quem lê (papel e modo
-- de visibilidade, na RLS das fichas) é calculado uma vez por consulta. `(select true ... limit 1)` no lugar de
-- `exists`: com `exists` o planejador troca a busca por id pela leitura da tabela inteira, sob a RLS dela.
do $hb_1316_avisos$
begin
  perform set_config('lock_timeout', '3s', true);
  drop policy if exists agent_inbox_items_segue_o_que_aponta on public.agent_inbox_items;
  create policy agent_inbox_items_segue_o_que_aponta on public.agent_inbox_items
    as restrictive for select to authenticated
    using (
      (para_user_id is null or para_user_id = (select auth.uid()))
      and (organization_id in (select public.fn_orgs_com_visao_total())
        or case
          when ref_kind is null or ref_kind in (
    'organization', 'plano', 'ai_budget', 'ai_agent', 'ai_provider_credential', 'ai_knowledge_source',
    'cache_hit_ratio', 'followup_flow', 'followup_flow_pointer', 'job_queue', 'cron_jobs', 'channel_session',
    'number_health', 'janela_de_envio_fechada', 'agenda_reminder_sender', 'catalog_feed_source',
    'billing_limite', 'billing_carteira', 'billing_assinatura') then true
          when ref_kind = 'conversation' then
            coalesce((select true from public.conversations c
                     where c.id = agent_inbox_items.ref_id and c.organization_id = agent_inbox_items.organization_id limit 1),
            not public.fn_aviso_aponta_para_algo_que_existe(organization_id, ref_kind, ref_id))
          when ref_kind = 'agent_case' then
            coalesce((select true from public.agent_cases k
                     where k.id = agent_inbox_items.ref_id and k.organization_id = agent_inbox_items.organization_id limit 1),
            not public.fn_aviso_aponta_para_algo_que_existe(organization_id, ref_kind, ref_id))
          when ref_kind = 'proposal' then
            coalesce((select true from public.crm_proposals p
                     where p.id = agent_inbox_items.ref_id and p.organization_id = agent_inbox_items.organization_id limit 1),
            not public.fn_aviso_aponta_para_algo_que_existe(organization_id, ref_kind, ref_id))
          when para_user_id is not null then true
          when ref_kind = 'lead' then
            coalesce((select true from public.crm_leads l
                     where l.id = agent_inbox_items.ref_id and l.organization_id = agent_inbox_items.organization_id limit 1),
            not public.fn_aviso_aponta_para_algo_que_existe(organization_id, ref_kind, ref_id))
          when ref_kind = 'appointment' then
            coalesce((select true from public.calendar_appointments a
                     where a.id = agent_inbox_items.ref_id and a.organization_id = agent_inbox_items.organization_id limit 1),
            not public.fn_aviso_aponta_para_algo_que_existe(organization_id, ref_kind, ref_id))
          when ref_kind = 'task' then
            coalesce((select true from public.crm_tasks t
                     where t.id = agent_inbox_items.ref_id and t.organization_id = agent_inbox_items.organization_id limit 1),
            not public.fn_aviso_aponta_para_algo_que_existe(organization_id, ref_kind, ref_id))
          when ref_kind in ('contact', 'jailbreak_escalation', 'lgpd_escalation') then
            coalesce((select true from public.conversations c
                     where c.contact_id = agent_inbox_items.ref_id and c.organization_id = agent_inbox_items.organization_id limit 1),
            (select true from public.crm_leads l
                        where l.contact_id = agent_inbox_items.ref_id and l.organization_id = agent_inbox_items.organization_id limit 1),
            not public.fn_aviso_aponta_para_algo_que_existe(organization_id, 'ficha_do_contato', ref_id))
          when ref_kind = 'followup_enrollment' then
            coalesce((select coalesce(
                        (select true from public.conversations c
                          where c.contact_id = e.contact_id and c.organization_id = e.organization_id limit 1),
                        (select true from public.crm_leads l
                          where l.contact_id = e.contact_id and l.organization_id = e.organization_id limit 1),
                        not public.fn_aviso_aponta_para_algo_que_existe(e.organization_id, 'ficha_do_contato', e.contact_id))
                       from public.followup_enrollments e
                      where e.id = agent_inbox_items.ref_id and e.organization_id = agent_inbox_items.organization_id limit 1),
            not public.fn_aviso_aponta_para_algo_que_existe(organization_id, ref_kind, ref_id))
          else (select public.fn_is_platform_admin())
        end));
end
$hb_1316_avisos$;

-- Quem, destas pessoas, lê este aviso na Central? Para o que sai sem sessão (push do celular). A pergunta é feita
-- à PRÓPRIA policy da tabela, como cada pessoa: papel `authenticated` e o `sub` dela, os dois só nesta transação e
-- devolvidos no fim. Nenhuma regra é repetida aqui. INVOKER porque dentro de `security definer` o Postgres proíbe
-- trocar de papel. Só o service role executa.
create or replace function public.fn_quem_alcanca_o_aviso(p_org uuid, p_aviso uuid, p_usuarios uuid[])
returns setof uuid
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $$
declare
  v_papel text := current_setting('role');
  v_claims text := current_setting('request.jwt.claims', true);
  v_claim text := current_setting('request.jwt.claim', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_usuario uuid;
  v_alcancam uuid[] := '{}';
begin
  perform set_config('request.jwt.claim', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('role', 'authenticated', true);
  foreach v_usuario in array coalesce(p_usuarios, '{}') loop
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', v_usuario, 'role', 'authenticated')::text, true);
    if exists (select 1 from public.agent_inbox_items i where i.id = p_aviso and i.organization_id = p_org) then
      v_alcancam := v_alcancam || v_usuario;
    end if;
  end loop;
  perform set_config('role', v_papel, true);
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim', coalesce(v_claim, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  return query select unnest(v_alcancam);
end
$$;
revoke execute on function public.fn_quem_alcanca_o_aviso(uuid, uuid, uuid[]) from public, anon, authenticated;
grant  execute on function public.fn_quem_alcanca_o_aviso(uuid, uuid, uuid[]) to service_role;

notify pgrst, 'reload schema';
