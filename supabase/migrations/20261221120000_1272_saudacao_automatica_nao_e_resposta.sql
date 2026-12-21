-- manifest: a saudação automática do app WhatsApp Business (`messages.metadata.resposta_automatica_do_app = true`, gravada desde a 2.28.1) deixa de contar como resposta da empresa no banco: `fn_mark_conversation_message` ainda move `last_message_at`, a prévia e `last_outbound_at` (o gatilho "contato sem resposta" segue contando dela), mas não zera as não lidas nem a espera da Fila (`awaiting_since`), e a entrada seguinte do cliente não a lê como resposta; `fn_demanda_respondida_sem_retorno` não fecha demanda por ela; `fn_mensagem_do_vendedor_e_atividade` não carimba a atividade do negócio com ela (D-262)
--
-- 1272 (D-262). A 2.28.1 passou a marcar a saudação que o app manda sozinho ~1 s depois da
-- primeira mensagem do lead, e o agente de IA já a ignora. As três funções abaixo ainda a liam
-- como fala da equipe:
--   - `fn_mark_conversation_message` zerava o contador de não lidas e dava a espera da Fila por
--     respondida: o lead que escreveu e só recebeu a saudação sumia de "aguardando";
--   - `fn_demanda_respondida_sem_retorno` fechava a demanda como "respondida e sem retorno";
--   - o gatilho do vendedor carimbava `crm_leads.last_activity_at`, e o radar de risco lia o
--     negócio como trabalhado.
--
-- `last_outbound_at` CONTINUA andando com a saudação, de propósito: é a régua do gatilho de
-- automação "contato sem resposta" (`lib/automacoes/varredura-sem-resposta.ts`), e a decisão do
-- dono do produto é que, sem agente ativo, ele dispare 30 min depois da saudação.
--
-- A função de carimbo não recebe o metadata (a assinatura fica, para não abrir uma segunda
-- sobrecarga): ela reconhece a saudação pela linha já gravada, na mesma conversa, `outbound`, com
-- `sent_at = p_at` e a marca. Os canais carimbam com o `sent_at` da linha.
--
-- Idempotente: só `create or replace function`; revoke/grant repetíveis. Sem BEGIN/COMMIT.

-- ── 1. O carimbo da conversa ──────────────────────────────────────────────
create or replace function public.fn_mark_conversation_message(p_conv uuid,p_direction text,p_preview text,p_at timestamptz)
returns void language plpgsql security definer set search_path=public, pg_temp as $$
declare c public.conversations; pre_contact uuid; v_automatica boolean := false; v_resposta timestamptz;
begin
 select * into c from public.conversations where id=p_conv;
 if not found then return; end if;
 pre_contact:=c.contact_id;
 perform public.fn_service_lock(c.organization_id,c.contact_id);
 -- ORDEM UNICA (issue #2884): o CONTATO antes da CONVERSA. Ver a 0681.
 perform 1 from public.contacts
   where id=pre_contact and organization_id=c.organization_id
   for no key update;
 select * into c from public.conversations where id=p_conv for no key update;
 if c.contact_id is distinct from pre_contact then raise exception 'service_contact_changed' using errcode='40001'; end if;
 if p_direction='inbound' and p_at<=c.service_closed_at then return; end if;
 -- D-262: a saudação automática do app não responde ninguém. Reconhecida pela
 -- linha já gravada (o carimbo não recebe o metadata).
 if p_direction='outbound' then
   v_automatica := exists (
     select 1 from public.messages m
      where m.organization_id=c.organization_id and m.conversation_id=p_conv
        and m.direction='outbound' and m.sent_at=p_at
        and coalesce(m.metadata->>'resposta_automatica_do_app','')='true');
 end if;
 -- A "última resposta" que a entrada compara: `last_outbound_at`, salvo quando
 -- ele é a saudação — aí vale a última saída que não é saudação.
 v_resposta := c.last_outbound_at;
 if p_direction='inbound' and v_resposta is not null and exists (
     select 1 from public.messages m
      where m.organization_id=c.organization_id and m.conversation_id=p_conv
        and m.direction='outbound' and m.sent_at=c.last_outbound_at
        and coalesce(m.metadata->>'resposta_automatica_do_app','')='true') then
   select max(m.sent_at) into v_resposta from public.messages m
    where m.organization_id=c.organization_id and m.conversation_id=p_conv
      and m.direction='outbound' and m.sent_at<=c.last_outbound_at
      and coalesce(m.metadata->>'resposta_automatica_do_app','')<>'true';
 end if;
 update public.conversations set
  last_message_at=greatest(last_message_at,p_at),
  last_message_preview=case when last_message_at is null or p_at>=last_message_at then p_preview else last_message_preview end,
  last_inbound_at=case when p_direction='inbound' then greatest(last_inbound_at,p_at) else last_inbound_at end,
  last_outbound_at=case when p_direction='outbound' then greatest(last_outbound_at,p_at) else last_outbound_at end,
  unread_count_for_assignee=case when p_direction='inbound' then unread_count_for_assignee+1 when p_direction='outbound' and not v_automatica then 0 else unread_count_for_assignee end,
  -- A régua da Fila (issue #990): ver a 0681. A saudação não mexe na espera.
  awaiting_since=case
    when p_direction='inbound' then
      case
        when p_at<=coalesce(v_resposta,'-infinity'::timestamptz) then
          coalesce(c.awaiting_since,greatest(coalesce(c.last_inbound_at,'-infinity'::timestamptz),p_at))
        when c.awaiting_since>coalesce(v_resposta,'-infinity'::timestamptz)
         and c.awaiting_since>coalesce(c.service_closed_at,'-infinity'::timestamptz) then
          least(c.awaiting_since,p_at)
        else p_at
      end
    else
      case
        when v_automatica then c.awaiting_since
        when c.awaiting_since is not null and p_at<c.awaiting_since then c.awaiting_since
        else c.last_inbound_at
      end
  end
 where id=p_conv and organization_id=c.organization_id;
 update public.contacts set last_activity_at=greatest(last_activity_at,p_at)
 where id=c.contact_id and organization_id=c.organization_id;
end; $$;
revoke execute on function public.fn_mark_conversation_message(uuid,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.fn_mark_conversation_message(uuid,text,text,timestamptz) to service_role;

-- ── 2. A demanda "respondida e sem retorno" ───────────────────────────────
create or replace function public.fn_demanda_respondida_sem_retorno(p_demanda uuid, p_corte timestamptz)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  with dem as (
    select d.id, d.organization_id, d.aberta_em, d.proximo_passo_em, d.prazo_em
      from public.demandas d
     where d.id = p_demanda and d.fechada_em is null
  ), escopo as (
    select m.direction, m.sent_at, m.sent_via, m.type, m.status, m.metadata, m.demanda_id
      from dem d
      join public.demanda_conversas dc
        on dc.demanda_id = d.id and dc.organization_id = d.organization_id
      join public.messages m
        on m.conversation_id = dc.conversation_id and m.organization_id = d.organization_id
     where m.sent_at >= d.aberta_em
       and coalesce(m.metadata->>'historico_importado', '') <> 'true'
  ), equipe as (
    select e.*,
           (e.direction = 'outbound'
            and e.sent_via in ('user', 'crm', 'external_device', 'ai')
            and e.type not in ('system', 'reaction')
            and e.status in ('sent', 'delivered', 'read')
            and not (e.metadata ? 'origem_automacao')
            and coalesce(e.metadata->>'via_api', '') <> 'true'
            -- D-262: a saudação automática do app não é resposta da equipe.
            and coalesce(e.metadata->>'resposta_automatica_do_app', '') <> 'true') as da_equipe,
           (e.direction = 'inbound' and e.type <> 'reaction') as do_cliente
      from escopo e
  ), marcos as (
    select
      coalesce(bool_or(do_cliente and (demanda_id = p_demanda or demanda_id is null)), false)
        as cliente_desta_demanda,
      max(sent_at) filter (where do_cliente) as ultima_do_cliente,
      max(sent_at) filter (where da_equipe) as ultima_da_equipe,
      (array_agg(sent_via order by sent_at desc) filter (where da_equipe))[1] as via_da_ultima
    from equipe
  )
  select coalesce((
    select d.id is not null
       and (d.proximo_passo_em is null or d.proximo_passo_em <= now())
       and (d.prazo_em is null or d.prazo_em <= now())
       and mk.cliente_desta_demanda
       and mk.ultima_do_cliente is not null
       and mk.ultima_da_equipe is not null
       and mk.ultima_da_equipe > mk.ultima_do_cliente
       and mk.ultima_da_equipe <= p_corte
       and not (mk.via_da_ultima = 'ai' and exists (
         select 1
           from public.agent_cases ac
           join public.demanda_conversas dc2
             on dc2.conversation_id = ac.conversation_id and dc2.organization_id = ac.organization_id
          where dc2.demanda_id = d.id
            and ac.organization_id = d.organization_id
            and ac.status in ('awaiting_human', 'escalated')))
      from dem d cross join marcos mk
  ), false);
$$;

revoke execute on function public.fn_demanda_respondida_sem_retorno(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_demanda_respondida_sem_retorno(uuid, timestamptz) to service_role;

-- ── 3. A atividade do vendedor no negócio ─────────────────────────────────
create or replace function public.fn_mensagem_do_vendedor_e_atividade()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
declare
  v_topo timestamptz;
  v_quantos integer;
begin
  -- D-262: a saudação automática do app não é fala do vendedor.
  if coalesce(new.metadata ->> 'resposta_automatica_do_app', '') = 'true' then
    return new;
  end if;

  -- O topo da ordem que o roteador usa — `coalesce(last_activity_at, created_at)`
  -- decrescente, na mesma precisão (milissegundo) — entre os negócios ABERTOS do
  -- MESMO contato e da MESMA organização.
  select date_trunc('milliseconds', coalesce(l.last_activity_at, l.created_at))
    into v_topo
    from public.crm_leads l
   where l.organization_id = new.organization_id
     and l.contact_id = new.contact_id
     and l.status = 'open'
   order by date_trunc('milliseconds', coalesce(l.last_activity_at, l.created_at)) desc
   limit 1;

  -- Contato sem negócio aberto: nada a carimbar.
  if v_topo is null then
    return new;
  end if;

  -- TOPO EMPATADO: o roteador responde `ambiguous_open_leads`, e é de propósito.
  select count(*)
    into v_quantos
    from public.crm_leads l
   where l.organization_id = new.organization_id
     and l.contact_id = new.contact_id
     and l.status = 'open'
     and date_trunc('milliseconds', coalesce(l.last_activity_at, l.created_at)) = v_topo;

  if v_quantos <> 1 then
    return new;
  end if;

  -- SÓ O TOPO ÚNICO, e nunca retrocede.
  update public.crm_leads l
     set last_activity_at = new.created_at
   where l.organization_id = new.organization_id
     and l.contact_id = new.contact_id
     and l.status = 'open'
     and date_trunc('milliseconds', coalesce(l.last_activity_at, l.created_at)) = v_topo
     and coalesce(l.last_activity_at, '-infinity'::timestamptz) < new.created_at;

  return new;
end$fn$;

revoke execute on function public.fn_mensagem_do_vendedor_e_atividade() from public, anon, authenticated;
grant execute on function public.fn_mensagem_do_vendedor_e_atividade() to service_role;

notify pgrst, 'reload schema';
