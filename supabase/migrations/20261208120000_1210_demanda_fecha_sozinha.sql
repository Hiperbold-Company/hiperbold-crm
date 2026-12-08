-- manifest: a demanda aberta fecha sozinha como resolvida quando a equipe (pessoa ou agente de IA) respondeu depois da última mensagem do cliente e o cliente ficou 24 h sem escrever; fn_demanda_fechar_respondidas_sem_retorno, chamada de hora em hora pelo cron demandas-fecha-sozinha (decisão do dono, 08/12)
--
-- A regra (decisão do dono do produto, 08/12/2026). Uma demanda aberta fecha
-- com desfecho 'resolvida' quando, olhando as conversas dela
-- (`demanda_conversas`) desde `aberta_em`:
--   1. existe ao menos uma mensagem do CLIENTE desta demanda (sem ela não houve
--      o que responder: demanda de prospecção, derivada, de follow-up ou aberta
--      à mão fica como está, e o desfecho dela continua sendo de uma pessoa);
--   2. existe uma RESPOSTA DA EQUIPE depois da última mensagem do cliente;
--   3. a última resposta da equipe tem mais de p_horas (24 h no cron);
--   4. a equipe não marcou compromisso datado: `proximo_passo_em` e `prazo_em`
--      não estão no futuro;
--   5. se a última resposta foi da IA, não há passagem para pessoa aberta numa
--      conversa da demanda (`agent_cases` em awaiting_human ou escalated): a IA
--      respondeu "vou chamar alguém" e a pessoa ainda não atendeu.
-- Se o cliente escrever depois, nada muda aqui: `fn_service_inbound` não acha
-- demanda aberta e abre uma NOVA, que é o comportamento de sempre.
--
-- O que conta como resposta da equipe: mensagem `outbound` que saiu
-- (`status` sent/delivered/read), escrita por pessoa ou por agente de IA —
-- `sent_via` in ('user','crm','external_device','ai') — e que não é aviso de
-- serviço nem gesto (`type` system/reaction), nem histórico importado do
-- celular, nem envio do motor de automação (`metadata.origem_automacao`), nem
-- mensagem que OUTRO SISTEMA mandou pela API da UAZAPI (`metadata.via_api`,
-- lib/channels/uazapi/ingest.ts: chega como external_device, mas não foi
-- digitada no aparelho).
-- NÃO conta: `sent_via` 'automation' (campanha, regra, aniversário, lembrete),
-- 'system' (aviso de handoff, integração por token), envio que falhou ou que
-- ainda está na fila. Essas mensagens nem contam como resposta nem zeram o
-- relógio: uma campanha mandada depois da resposta não esconde a resposta.
-- 'crm' entra porque é o valor padrão da coluna, gravado pelos caminhos
-- antigos de envio pela tela. A mensagem do cliente que conta é a recebida que
-- não é reação nem histórico importado — os mesmos cortes de
-- `fn_demanda_abre_no_inbound`.
--
-- Duas demandas abertas na mesma conversa. A recebida é carimbada com a
-- demanda dela (`messages.demanda_id`, por `fn_service_inbound`); a enviada
-- NÃO é carimbada em caminho nenhum, então a resposta da equipe não tem como
-- ser atribuída a uma demanda só. Por isso a condição 1 exige recebida DESTA
-- demanda (`demanda_id` = a demanda, ou nulo nas recebidas anteriores à 0222):
-- a demanda aberta à mão ao lado de uma demanda de entrada não fecha junto com
-- ela. Já a "última mensagem do cliente" (condição 2) olha TODAS as recebidas
-- das conversas da demanda: qualquer fala do cliente segura o fechamento.
--
-- Por que isto não reintroduz o que a 0222 removeu. O gatilho
-- `trg_demanda_fecha_com_conversa` fechava a demanda quando a CONVERSA era
-- encerrada, e saiu porque "conversa encerra atendimento; demanda exige
-- desfecho explícito": fechar a conversa não diz que o problema acabou. Aqui o
-- status da conversa não entra na conta, e o desfecho é declarado e
-- distinguível: a linha da timeline sai com `actor_kind='system'`, motivo
-- legível e `payload.automatico = true`, e `encerrada_por` fica nulo. Quem
-- quiser o fechamento manual com outro desfecho continua tendo o PATCH de
-- /api/v1/demandas/[id] (fn_demanda_encerrar) enquanto o prazo não vence.
--
-- Concorrência. A mensagem do cliente não sobe `demandas.revision`, então o CAS
-- de `fn_demanda_encerrar` não pegaria "o cliente escreveu entre a leitura e o
-- fechamento". Por isso cada candidata é fechada sob a trava
-- `fn_service_lock(org, contato)` — a mesma de `fn_service_inbound` — e a regra
-- inteira é REAVALIADA depois da trava. Cada candidata roda no próprio bloco de
-- exceção: uma que falhe não derruba o lote, e volta contada em `falhas`.
-- Lote limitado (p_limite, teto 500) porque as travas ficam presas até a
-- chamada voltar; a rota chama de novo enquanto o lote EXAMINADO vier cheio.
--
-- Organização parada (`fn_org_operante`) fica de fora: não há atendimento
-- acontecendo ali, e as demandas dela fecham na primeira rodada depois de
-- reativada.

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
            and coalesce(e.metadata->>'via_api', '') <> 'true') as da_equipe,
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

-- O retorno mudou de forma durante a revisão (tabela → jsonb) e `create or
-- replace` não troca tipo de retorno: o drop deixa o bloco reaplicável em
-- qualquer banco que tenha recebido a versão anterior.
drop function if exists public.fn_demanda_fechar_respondidas_sem_retorno(integer, integer, uuid);

create or replace function public.fn_demanda_fechar_respondidas_sem_retorno(
  p_horas integer default 24,
  p_limite integer default 200,
  p_org uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_corte timestamptz;
  v_limite integer;
  v_examinadas integer := 0;
  v_fechadas jsonb := '[]'::jsonb;
  v_falhas jsonb := '[]'::jsonb;
  cand record;
  d public.demandas;
begin
  if p_horas is null or p_horas < 1 then
    raise exception 'invalid_horas' using errcode = '22023';
  end if;
  v_corte := clock_timestamp() - make_interval(hours => p_horas);
  v_limite := greatest(1, least(coalesce(p_limite, 200), 500));

  for cand in
    select x.id, x.organization_id as org, x.contact_id
      from public.demandas x
     where x.fechada_em is null
       and (p_org is null or x.organization_id = p_org)
       and (x.proximo_passo_em is null or x.proximo_passo_em <= now())
       and (x.prazo_em is null or x.prazo_em <= now())
       and public.fn_org_operante(x.organization_id)
       and public.fn_demanda_respondida_sem_retorno(x.id, v_corte)
     order by x.aberta_em
     limit v_limite
  loop
    v_examinadas := v_examinadas + 1;
    begin
      perform public.fn_service_lock(cand.org, cand.contact_id);
      select * into d from public.demandas
       where id = cand.id and organization_id = cand.org
       for no key update;
      -- Reavaliada SOB a trava, a regra inteira (compromisso datado, passagem
      -- para pessoa e mensagem nova inclusive): o cliente pode ter escrito, ou
      -- alguém pode ter marcado próximo passo ou encerrado à mão, entre a
      -- leitura acima e aqui.
      if not found or d.fechada_em is not null or d.contact_id is distinct from cand.contact_id
         or (d.proximo_passo_em is not null and d.proximo_passo_em > now())
         or (d.prazo_em is not null and d.prazo_em > now())
         or not public.fn_demanda_respondida_sem_retorno(d.id, v_corte) then
        continue;
      end if;

      -- Mesmo efeito de fn_demanda_encerrar (desfecho 'resolvida', ator nulo),
      -- com a linha da timeline marcada como automática. Mudou o fechamento
      -- manual? Confira este também.
      update public.demandas set revision = revision + 1, desfecho = 'resolvida',
             fechada_em = clock_timestamp(), encerrada_por = null, estado = 'resolvida',
             proximo_passo = null, proximo_passo_em = null, updated_at = clock_timestamp()
       where id = d.id and organization_id = cand.org
      returning * into d;

      insert into public.crm_lead_activities
        (organization_id, lead_id, contact_id, source_module, source_id, type,
         payload, performed_at, performed_by_user_id, actor_kind, reason)
      select cand.org, l.id, d.contact_id, 'crm', d.id, 'demand_closed',
             jsonb_build_object('demanda_id', d.id, 'desfecho', 'resolvida', 'automatico', true,
                                'horas_sem_retorno', p_horas),
             clock_timestamp(), null, 'system',
             'Encerrada automaticamente: a equipe respondeu e o cliente não voltou a escrever'
        from public.crm_leads l
       where l.organization_id = cand.org and l.contact_id = d.contact_id;

      v_fechadas := v_fechadas || jsonb_build_array(
        jsonb_build_object('organization_id', cand.org, 'demanda_id', d.id, 'contact_id', d.contact_id));
    exception when others then
      -- Sem o texto do erro no retorno: ele vai ao Sentry pela rota, e só ids e
      -- o código saem daqui. O texto fica no log do Postgres.
      raise warning 'fn_demanda_fechar_respondidas_sem_retorno: demanda % não fechou: % (%)',
        cand.id, sqlerrm, sqlstate;
      v_falhas := v_falhas || jsonb_build_array(
        jsonb_build_object('organization_id', cand.org, 'demanda_id', cand.id, 'sqlstate', sqlstate));
    end;
  end loop;

  return jsonb_build_object(
    'examinadas', v_examinadas,
    'limite', v_limite,
    'fechadas', v_fechadas,
    'falhas', v_falhas
  );
end;
$$;

revoke execute on function public.fn_demanda_fechar_respondidas_sem_retorno(integer, integer, uuid) from public, anon, authenticated;
grant execute on function public.fn_demanda_fechar_respondidas_sem_retorno(integer, integer, uuid) to service_role;

comment on function public.fn_demanda_fechar_respondidas_sem_retorno(integer, integer, uuid) is
  '1210: fecha como resolvida a demanda aberta em que a equipe (pessoa ou IA; não automação, campanha, aviso de sistema nem envio via API de outro sistema) respondeu depois da última mensagem do cliente e o cliente ficou p_horas sem escrever. Exige mensagem do cliente desta demanda desde aberta_em; pula compromisso datado (proximo_passo_em ou prazo_em no futuro) e, quando a última resposta foi da IA, passagem para pessoa aberta (agent_cases awaiting_human/escalated). Fecha sob fn_service_lock e reavalia a regra depois da trava; lote de até 500; org parada fica de fora. Devolve {examinadas, limite, fechadas:[{organization_id, demanda_id, contact_id}], falhas:[{organization_id, demanda_id, sqlstate}]}. Timeline: demand_closed com actor_kind system e payload.automatico = true. Chamada pelo cron demandas-fecha-sozinha.';

notify pgrst, 'reload schema';
