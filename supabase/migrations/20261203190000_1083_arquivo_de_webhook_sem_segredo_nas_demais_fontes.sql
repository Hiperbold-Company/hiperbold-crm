-- manifest: O arquivo de webhook (`webhook_events_log`) deixa de guardar o que serve de reenvio nas fontes que não são o WAHA: coluna `webhook_source_id` (FK para `webhook_sources`, `on delete set null`) substitui o token do caminho da captação, que sai de todas as linhas (backfill pelo token antes); a assinatura da Nuvemshop vira `sha256:<hex>`; cabeçalhos perdem credencial e ficam com a assinatura em hash. Prova em `tests/invariants/arquivo-de-webhook-sem-segredo.test.ts`.
-- 1083 — O arquivo de webhook sem segredo nas demais fontes (D-249 item 5, fork Hiperbold).
--
-- O defeito. A 1080 limpou só as linhas do WAHA. O arquivo é legível por gerente+ pela REST
-- (`webhook_events_log_tenant_read`, 0902), e as outras fontes ainda guardavam:
--   - a captação (`/api/v1/webhooks/in/<token>`): o token do caminho em `webhook_path_token`. É o mesmo
--     token que a 0948 tirou da leitura da sessão em `webhook_sources` (com ele, fonte sem segredo recebe
--     lead falso); o arquivo o devolvia. A tela e o agente filtravam o arquivo por esse token;
--   - a Nuvemshop: a assinatura crua (`signature_header` e `x-linkedstore-hmac-sha256` nos cabeçalhos), HMAC
--     só do corpo, sem carimbo de tempo, com o corpo ao lado;
--   - os canais pela rota genérica (Meta, Zernio, UAZAPI...): a assinatura crua nos cabeçalhos
--     (`x-hub-signature-256` etc.), também HMAC só do corpo.
--
-- A correção. A captação aponta a fonte por `webhook_source_id` (o id não é segredo e sobrevive à rotação do
-- token); a leitura da tela e do agente passa a filtrar por ele e pela organização. Nenhuma fonte grava mais
-- o token do caminho, e as linhas antigas o perdem DEPOIS do backfill. A assinatura vira `sha256:<hex>` no
-- mesmo formato da 1080 (dá para comparar e reconferir, não para reapresentar). Credencial nos cabeçalhos
-- sai. O corpo fica: o reprocessamento lê `payload_parsed`.
--
-- Fora daqui: a cobrança (Stripe) grava `organization_id` nulo (só o admin da plataforma lê) e um corpo
-- reduzido a id e tipo, que a assinatura não cobre: não há o que reenviar.
--
-- Idempotente: cada UPDATE só casa linha que ainda não está no formato final. No baseline: apêndice
-- idêntico, antes da VARREDURA anon (não cria função).

alter table public.webhook_events_log add column if not exists webhook_source_id uuid;

do $hb_1083_fk$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'webhook_events_log_webhook_source_id_fkey'
       and conrelid = 'public.webhook_events_log'::regclass
  ) then
    alter table public.webhook_events_log
      add constraint webhook_events_log_webhook_source_id_fkey
      foreign key (webhook_source_id) references public.webhook_sources(id) on delete set null;
  end if;
end
$hb_1083_fk$;

create index if not exists webhook_events_log_fonte_idx
  on public.webhook_events_log (webhook_source_id, received_at desc)
  where webhook_source_id is not null;

comment on column public.webhook_events_log.webhook_source_id is
  'Fonte de captação (webhook_sources) que recebeu a entrega. Substitui o filtro pelo token do caminho, que o arquivo não guarda mais (migration 1083, D-249 item 5).';

-- As linhas antigas da captação passam a apontar a fonte pelo id, ANTES de o token sair: o token só casa com
-- a fonte enquanto ela não o rotacionou, e a organização vai junto no casamento.
update public.webhook_events_log w
   set webhook_source_id = s.id
  from public.webhook_sources s
 where w.provider = 'generic'
   and w.webhook_source_id is null
   and w.webhook_path_token is not null
   and s.path_token = w.webhook_path_token
   and s.organization_id = w.organization_id;

-- Nenhuma fonte grava mais o token do caminho no arquivo (o WAHA desde a 1080, a captação desde esta).
update public.webhook_events_log
   set webhook_path_token = null
 where webhook_path_token is not null;

-- A assinatura da Nuvemshop vira o mesmo hash da 1080 (HMAC só do corpo, sem carimbo de tempo: com o corpo
-- ao lado, reenviava a entrega).
update public.webhook_events_log
   set signature_header = 'sha256:' || encode(sha256(convert_to(signature_header, 'UTF8')), 'hex')
 where provider = 'nuvemshop'
   and signature_header is not null
   and signature_header not like 'sha256:%';

-- Cabeçalhos (TODAS as linhas, inclusive provider 'waha'): credencial e cabeçalho que carrega o caminho da
-- requisição (`x-pathname` traz o token do webhook) saem, assinatura (nome com `signature` ou `hmac`) fica em hash. Mesma regra de
-- `lib/webhooks/arquivo-sem-segredo.ts`.
update public.webhook_events_log w
   set headers = (
     select coalesce(jsonb_object_agg(
              e.key,
              case
                when (lower(e.key) like '%signature%' or lower(e.key) like '%hmac%')
                     and jsonb_typeof(e.value) = 'string'
                     and (e.value #>> '{}') not like 'sha256:%'
                  then to_jsonb('sha256:' || encode(sha256(convert_to(e.value #>> '{}', 'UTF8')), 'hex'))
                else e.value
              end), '{}'::jsonb)
       from jsonb_each(w.headers) e
      where not (lower(e.key) like 'authorization%'
                 or lower(e.key) in ('cookie', 'x-api-key', 'asaas-access-token', 'x-turnstile-token',
                              'x-pathname', 'x-forwarded-uri', 'x-original-uri', 'x-original-url',
                              'x-rewrite-url', 'x-invoke-path', 'x-matched-path', 'proxy-authorization',
                              'x-webhook-token', 'x-auth-token', 'apikey', 'x-access-token'))
   )
 where w.headers is not null
   -- CASE e não AND: o Postgres não garante a ordem do AND, e jsonb_each recusa o que não é objeto.
   and case when jsonb_typeof(w.headers) = 'object' then exists (
     select 1 from jsonb_each(w.headers) e
      where lower(e.key) like 'authorization%'
         or lower(e.key) in ('cookie', 'x-api-key', 'asaas-access-token', 'x-turnstile-token',
                              'x-pathname', 'x-forwarded-uri', 'x-original-uri', 'x-original-url',
                              'x-rewrite-url', 'x-invoke-path', 'x-matched-path', 'proxy-authorization',
                              'x-webhook-token', 'x-auth-token', 'apikey', 'x-access-token')
         or ((lower(e.key) like '%signature%' or lower(e.key) like '%hmac%')
             and jsonb_typeof(e.value) = 'string'
             and (e.value #>> '{}') not like 'sha256:%')
   ) else false end;
