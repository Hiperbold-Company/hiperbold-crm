-- manifest: O conteúdo pessoal dos eventos internos já processados tem prazo: `fn_esvaziar_conteudo_de_eventos_processados` tira de `event_log.payload` o trecho da mensagem, o telefone, o texto e o autor do comentário e o título do negócio depois de 90 dias (`EVENT_CONTENT_RETENTION_DAYS`, piso de 14 no corpo), e reduz o evento da Nuvemshop aos identificadores. A linha nunca é apagada, porque é ela que impede gatilho repetido. Chamada em lotes pelo cron `data-retention`, com índice parcial próprio.

-- O CONTEÚDO DE EVENTO JÁ PROCESSADO TEM PRAZO; A LINHA, NÃO.
--
-- O `event_log` guardava para sempre o trecho da mensagem, o telefone e o texto
-- do comentário que passaram por ele. A linha não pode ser apagada: ela é o
-- livro-razão que impede os gatilhos de tempo de dispararem duas vezes. Esta
-- função ESVAZIA, em lotes, e nunca apaga linha:
--
--   * só evento já processado (`done`/`dead`): o pendente ainda vai ser lido;
--   * só depois do prazo pedido pelo cron (padrão de 90 dias, variável
--     `EVENT_CONTENT_RETENTION_DAYS`), com piso de 14 dias aqui no corpo;
--   * só as chaves de conteúdo. As que os crons conferem para não disparar de
--     novo (`rule_id`, `ancora`, `ano_do_aniversario`, `data_alvo`, `date`,
--     `local_date`, `reserva_id`, `valor`, `campo`, `dias`) não estão na lista;
--   * `channel_session.status_changed` fica de fora: o histórico de quedas
--     (`lib/channels/historico/quedas.ts`) lê o número da época, que é o da
--     empresa, não o do cliente;
--   * o evento da Nuvemshop leva o corpo inteiro do pedido (nome, endereço): é
--     reduzido aos identificadores.
--
-- O índice PARCIAL guarda só o que ainda tem conteúdo e encolhe conforme a
-- rodada avança. O predicado da função repete o do índice com os MESMOS
-- literais (o planejador não casa parâmetro com predicado de índice). O UPDATE
-- repete idade e estado: a linha pode mudar enquanto espera a trava.

create index if not exists event_log_conteudo_a_esvaziar_idx
  on public.event_log (created_at)
  where status in ('done','dead')
    and event_type <> 'channel_session.status_changed'
    and jsonb_typeof(payload) = 'object'
    and (payload ?| array['body_preview','body','phone_number','peer_phone','external_id','texto','autor_id','autor_usuario','title']
         or (entity_kind = 'nuvemshop_webhook' and payload - array['id','store_id','product_id','acao','event'] <> '{}'::jsonb));

create or replace function public.fn_esvaziar_conteudo_de_eventos_processados(
  p_retencao_dias int default null,
  p_limite int default null
) returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_dias int := greatest(coalesce(p_retencao_dias, 90), 14);
  v_limite int := least(greatest(coalesce(p_limite, 1000), 1), 10000);
  v_esvaziadas int;
begin
  with vencidos as (
    select e.id
      from public.event_log e
     where e.created_at < now() - make_interval(days => v_dias)
       and e.status in ('done','dead')
       and e.event_type <> 'channel_session.status_changed'
       and jsonb_typeof(e.payload) = 'object'
       and (e.payload ?| array['body_preview','body','phone_number','peer_phone','external_id','texto','autor_id','autor_usuario','title']
            or (e.entity_kind = 'nuvemshop_webhook' and e.payload - array['id','store_id','product_id','acao','event'] <> '{}'::jsonb))
     order by e.created_at
     limit v_limite
  )
  update public.event_log e
     set payload = case
           when e.entity_kind = 'nuvemshop_webhook' then
             jsonb_strip_nulls(jsonb_build_object(
               'id', e.payload->'id',
               'store_id', e.payload->'store_id',
               'product_id', e.payload->'product_id',
               'acao', e.payload->'acao',
               'event', e.payload->'event'))
           else e.payload - array['body_preview','body','phone_number','peer_phone','external_id','texto','autor_id','autor_usuario','title']
         end,
         -- A marca é o que o Reenviar da automação lê para recusar (409
         -- `event_content_expired`) em vez de mandar o evento incompleto.
         metadata = coalesce(e.metadata, '{}'::jsonb)
                    || jsonb_build_object('conteudo_esvaziado_em', now())
    from vencidos v
   where e.id = v.id
     and e.status in ('done','dead')
     and e.created_at < now() - make_interval(days => v_dias);
  get diagnostics v_esvaziadas = row_count;
  return v_esvaziadas;
end;
$$;

revoke execute on function public.fn_esvaziar_conteudo_de_eventos_processados(int, int) from public, anon, authenticated;
grant execute on function public.fn_esvaziar_conteudo_de_eventos_processados(int, int) to service_role;

notify pgrst, 'reload schema';
