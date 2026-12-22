-- 1296 — A REENTREGA DO WEBHOOK LGPD DA NUVEMSHOP CRIAVA PEDIDO DUPLICADO
-- manifest: **Reentrega do aviso da Nuvemshop não duplica pedido de LGPD.** Apaga as linhas repetidas de `webhook_events_log` do provedor `nuvemshop` (fica a mais antiga por organização, evento e chave) e cria o índice único parcial `uniq_webhook_events_log_nuvemshop`. As rotas tratam a repetição: dentro de 72 h responde 200 sem refazer; entrega em andamento responde 503; fora disso refaz na mesma linha. Idempotente.
-- A tabela é o arquivo dos avisos recebidos: nenhuma chave estrangeira aponta para ela.

with duplicatas as (
  select id,
         row_number() over (
           partition by organization_id, provider, event_type, external_id
           order by received_at asc, id asc
         ) as entrega
  from public.webhook_events_log
  where provider = 'nuvemshop'
    and organization_id is not null
    and event_type is not null
    and external_id is not null
)
delete from public.webhook_events_log
where id in (select id from duplicatas where entrega > 1);

create unique index if not exists uniq_webhook_events_log_nuvemshop
  on public.webhook_events_log (organization_id, provider, event_type, external_id)
  where provider = 'nuvemshop';
