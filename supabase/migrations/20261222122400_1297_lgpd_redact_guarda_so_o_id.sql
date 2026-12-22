-- 1297 — O PEDIDO DE EXCLUSÃO GUARDAVA O CONTATO DE QUEM PEDIU PARA SER APAGADO
-- manifest: **Pedido de exclusão da Nuvemshop guarda só o id do titular na loja.** Reduz `lgpd_requests.request_payload.customer` a `{ id }` (ou `null`, sem id) em todo pedido `redact` já gravado; a rota passa a gravar assim. O pedido de cópia dos dados (`data_request`) não muda. Idempotente.

update public.lgpd_requests
   set request_payload = jsonb_set(
         request_payload,
         '{customer}',
         case when request_payload->'customer' ? 'id'
              then jsonb_build_object('id', request_payload->'customer'->'id')
              else 'null'::jsonb end)
 where request_type = 'redact'
   -- CASE, não AND: o SQL não garante a ordem, e `- 'id'` num `customer` nulo é erro.
   and case when jsonb_typeof(request_payload->'customer') = 'object'
            then (request_payload->'customer') - 'id' <> '{}'::jsonb
            else false end;
