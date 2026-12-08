-- manifest: **Enriquecimento de contatos ("Buscar dados da empresa").** Tabela `contact_enrichments` (um vigente por contato: fonte `site` | `busca` | `nenhum` (tentativa paga sem resultado), dados jsonb da empresa, coletado_em, tentativa_em, custo_tokens, provedor), RLS `tenant_isolation_contact_enrichments_select` (só leitura) por organização herdando a visibilidade do contato, `authenticated` só lê e o servidor escreve pela `fn_contact_enrichment_gravar` (invoker, só service_role, com `fn_service_lock` e recusa se o contato foi anonimizado); `fn_lgpd_cascade_redact_contact` (corpo vigente, o da 1017) apaga o enriquecimento do contato anonimizado. Idempotente; apêndice igual no `baseline.sql`, acima da VARREDURA anon.

-- ---- enriquecimento de contatos: "Buscar dados da empresa" (migration 1150, fork Hiperbold) ----
-- Espelho da migration 20261204200000_1150_enriquecimento_de_contatos.sql. Antes da VARREDURA anon:
-- redefine função (a cascata de LGPD), e função criada depois dela nasceria exposta em quem atualiza.
--
-- 1150, enriquecimento de contatos (fork Hiperbold, plano aprovado pelo dono do produto em 04/12/2026).
--
-- O bloco "Sobre a empresa" da conversa só tinha dado para contato vindo da Prospecção. Agora, sob
-- demanda (botão "Buscar dados da empresa", rota POST /api/v1/contacts/:id/enriquecimento), o CRM lê o
-- site do domínio do e-mail corporativo ou pesquisa o campo Empresa no provedor da Prospecção da
-- organização, e guarda o resultado aqui.
--
--  1. `contact_enrichments`: um registro VIGENTE por contato (unique organização + contato), com a
--     fonte (CHECK site | busca | nenhum), os dados (jsonb, mesmo formato do enriquecimento da Prospecção mais
--     descrição, setor, cidade e telefone do site), quando foi colhido, os tokens de IA gastos e o
--     provedor de busca usado. `tentativa_em` carimba a última tentativa paga (com ou sem resultado),
--     e a gravação passa pela `fn_contact_enrichment_gravar` (condicional ao contato, sob `fn_service_lock`).
--  2. RLS `tenant_isolation_contact_enrichments_select` (só leitura) por `fn_user_org_ids()`, herdando a visibilidade
--     do contato (`exists` em contacts). `authenticated` só lê; quem escreve é o servidor (service
--     role, com a organização da sessão). anon não tem nada.
--  3. LGPD: `fn_lgpd_cascade_redact_contact` (corpo vigente, o da 1017) ganha o passo 6y, que apaga
--     o enriquecimento do contato anonimizado.
--
-- Idempotente: create ... if not exists, drop/create policy, create or replace. Gates:
-- tests/invariants/enriquecimento-de-contatos.test.ts e tests/invariants/cascata-lgpd-nao-encolhe.test.ts.

create table if not exists public.contact_enrichments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  fonte text not null,
  dados jsonb not null default '{}'::jsonb,
  coletado_em timestamptz not null default now(),
  tentativa_em timestamptz,
  custo_tokens integer not null default 0,
  provedor text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint contact_enrichments_fonte_check check (fonte in ('site', 'busca', 'nenhum')),
  constraint contact_enrichments_dados_check check (jsonb_typeof(dados) = 'object'),
  constraint contact_enrichments_custo_check check (custo_tokens >= 0),
  constraint contact_enrichments_provedor_check check (provedor is null or char_length(provedor) <= 40),
  constraint contact_enrichments_um_por_contato unique (organization_id, contact_id)
);

create index if not exists contact_enrichments_contato_idx
  on public.contact_enrichments (contact_id);

alter table public.contact_enrichments enable row level security;

-- Só leitura: quem escreve é o servidor (service_role, que não passa pela RLS). Policy FOR ALL
-- só por organização entraria na dívida de RBAC (rbac-config-ia-canais.test.ts).
drop policy if exists tenant_isolation_contact_enrichments_all on public.contact_enrichments;
drop policy if exists tenant_isolation_contact_enrichments_select on public.contact_enrichments;
create policy tenant_isolation_contact_enrichments_select on public.contact_enrichments
  for select
  using (
    organization_id in (select public.fn_user_org_ids())
    and exists (select 1 from public.contacts c where c.id = contact_enrichments.contact_id)
  );

-- O default ACL do Supabase dá tudo aos três papéis: tira tudo e devolve só o que cada um usa.
revoke all on public.contact_enrichments from public, anon, authenticated, service_role;
grant select on public.contact_enrichments to authenticated;
grant select, insert, update, delete on public.contact_enrichments to service_role;

comment on table public.contact_enrichments is
  'Migration 1150 (fork Hiperbold): dados públicos da EMPRESA do contato, colhidos sob demanda (POST /api/v1/contacts/:id/enriquecimento). Um vigente por contato; escrita só pelo servidor; apagado na anonimização.';

-- Tentativa PAGA sem resultado (auditoria de segurança de 04/12): a busca que chamou o provedor ou o
-- modelo e não rendeu dado conta no dia e arma o intervalo de 7 dias do contato. `tentativa_em` é o
-- carimbo da última tentativa paga; a linha sem dado nenhum tem `fonte = 'nenhum'` (dados `{}`), e a
-- tentativa que falha depois de uma coleta boa só carimba `tentativa_em`, sem tocar no dado.
alter table public.contact_enrichments add column if not exists tentativa_em timestamptz;
alter table public.contact_enrichments drop constraint if exists contact_enrichments_fonte_check;
alter table public.contact_enrichments add constraint contact_enrichments_fonte_check
  check (fonte in ('site', 'busca', 'nenhum'));

-- A GRAVAÇÃO, condicional ao contato: só grava se ele existe na organização, não está anonimizado e não
-- é grupo. Toma `fn_service_lock` (a mesma trava da cascata de LGPD, que a toma antes de ler o contato),
-- então a anonimização que começou no meio da busca ou já acabou (e aqui se lê `is_anonymized`) ou
-- espera esta gravação terminar (e apaga o que ela gravou). Devolve o carimbo gravado, ou null quando
-- recusou. `p_fonte = 'nenhum'` registra só a tentativa.
create or replace function public.fn_contact_enrichment_gravar(
  p_organization_id uuid,
  p_contact_id uuid,
  p_fonte text,
  p_dados jsonb,
  p_custo_tokens integer,
  p_provedor text
) returns timestamptz
    language plpgsql security invoker
    set search_path to 'public', 'pg_temp'
    as $$
declare
  v_agora timestamptz := clock_timestamp();
begin
  if p_fonte is null or p_fonte not in ('site', 'busca', 'nenhum') then
    raise exception 'fonte inválida' using errcode = '22023';
  end if;
  perform public.fn_service_lock(p_organization_id, p_contact_id);
  perform 1 from public.contacts c
   where c.id = p_contact_id
     and c.organization_id = p_organization_id
     and c.is_anonymized is not true
     and c.kind is distinct from 'whatsapp_group';
  if not found then
    return null;
  end if;

  if p_fonte = 'nenhum' then
    insert into public.contact_enrichments
      (organization_id, contact_id, fonte, dados, coletado_em, tentativa_em, custo_tokens, provedor, updated_at)
    values
      (p_organization_id, p_contact_id, 'nenhum', '{}'::jsonb, v_agora, v_agora,
       greatest(coalesce(p_custo_tokens, 0), 0), p_provedor, v_agora)
    on conflict (organization_id, contact_id) do update
      set tentativa_em = excluded.tentativa_em,
          updated_at = excluded.updated_at;
  else
    insert into public.contact_enrichments
      (organization_id, contact_id, fonte, dados, coletado_em, tentativa_em, custo_tokens, provedor, updated_at)
    values
      (p_organization_id, p_contact_id, p_fonte, coalesce(p_dados, '{}'::jsonb), v_agora, v_agora,
       greatest(coalesce(p_custo_tokens, 0), 0), p_provedor, v_agora)
    on conflict (organization_id, contact_id) do update
      set fonte = excluded.fonte,
          dados = excluded.dados,
          coletado_em = excluded.coletado_em,
          tentativa_em = excluded.tentativa_em,
          custo_tokens = excluded.custo_tokens,
          provedor = excluded.provedor,
          updated_at = excluded.updated_at;
  end if;
  return v_agora;
end;
$$;

revoke execute on function public.fn_contact_enrichment_gravar(uuid, uuid, text, jsonb, integer, text) from public, anon, authenticated;
grant execute on function public.fn_contact_enrichment_gravar(uuid, uuid, text, jsonb, integer, text) to service_role;

-- A cascata de anonimização alcança o enriquecimento (1150). `create or replace` com o corpo VIGENTE
-- de `fn_lgpd_cascade_redact_contact` (a última definição anterior, a da 1017) mais o passo 6y.
-- Mesma assinatura; grants reaplicados.

create or replace function public.fn_lgpd_cascade_redact_contact(p_organization_id uuid, p_contact_id uuid, p_request_id uuid) returns jsonb
    language plpgsql security definer
    set search_path to 'public', 'extensions', 'pg_temp'
    as $$
declare
  v_already bool;
  v_counts jsonb := '{}'::jsonb;
  v_media_paths text[] := '{}';
  v_anon_label text;
  v_count int;
  v_variantes text[] := '{}';
  v_secao record;
  v_secoes jsonb := '{}'::jsonb;
begin
  perform public.fn_service_lock(p_organization_id,p_contact_id);
  select is_anonymized into v_already
    from contacts
    where id = p_contact_id and organization_id = p_organization_id;

  if not found then
    raise exception 'contact not found' using errcode = 'P0002';
  end if;

  if v_already then
    return jsonb_build_object('already_anonymized', true, 'counts', v_counts, 'media_paths', v_media_paths);
  end if;

  -- O rótulo NÃO deriva mais do id (issue #2342): `fn_lgpd_rotulo_anonimizado`
  -- gera um sufixo OPACO (aleatório, gravado no passo 1 abaixo). Antes, o
  -- sufixo eram os 8 primeiros caracteres do uuid do contato — quem tem o
  -- banco casava `Cliente Anonimizado #7a5f0011` com a linha `7a5f0011-…` e
  -- reidentificava o titular pelo próprio rótulo (pseudonimização, não
  -- anonimização: RGPD considerando 26, LGPD art. 12 e art. 13 §4).
  v_anon_label := public.fn_lgpd_rotulo_anonimizado(p_contact_id);

  -- Seções de módulo (D8, 0485): a redação delas é do gatilho
  -- `trg_lgpd_secoes_de_modulo`, que não devolve contagem — mas a contagem é
  -- EVIDÊNCIA (vai para `cascaded_to` no audit e no retorno). Uma chave por
  -- seção declarada, com o nome da tabela, contando pela MESMA `ligacao` do
  -- gatilho ($1 = organização, $2 = contato). Conta ANTES do passo 1 (que
  -- dispara o gatilho): a seção que soltar a própria ligação seguiria contada.
  -- Sem o módulo a tabela não existe e a chave não aparece. Seção com ligação
  -- vazia não é contada: o erro nomeado (`modulo_secao_invalida`) é do gatilho.
  for v_secao in
    select tabela, ligacao from public.modulo_secoes_lgpd order by modulo, tabela
  loop
    if to_regclass(format('public.%I', v_secao.tabela)) is not null
       and btrim(v_secao.ligacao) <> '' then
      execute format('select count(*) from public.%I where (%s)', v_secao.tabela, v_secao.ligacao)
        into v_count using p_organization_id, p_contact_id;
      v_secoes := v_secoes || jsonb_build_object(v_secao.tabela, v_count);
    end if;
  end loop;

  -- (9043) As variantes do principal E dos telefones extras, lidas ANTES de
  -- apagar os extras (passo 1b): o candidato da prospecção casado pelo número
  -- extra também é da pessoa que pediu para ser esquecida.
  select coalesce(array_agg(distinct v), '{}')
    into v_variantes
    from (
      select unnest(public.fn_telefone_variantes(c.phone_number)) as v
        from contacts c
       where c.id = p_contact_id and c.organization_id = p_organization_id
      union all
      select unnest(public.fn_telefone_variantes(t.phone_number))
        from contact_phones t
       where t.contact_id = p_contact_id and t.organization_id = p_organization_id
    ) as todas;

  select coalesce(array_agg(distinct media_storage_path) filter (where media_storage_path is not null), '{}')
    into v_media_paths
    from messages
    where organization_id = p_organization_id
      and conversation_id in (
        select id from conversations
          where contact_id = p_contact_id and organization_id = p_organization_id
      );

  -- 1. contacts (irreversible)
  update contacts set
    name = v_anon_label,
    display_name = v_anon_label,
    email = null,
    phone_number = null,
    phone_type = null,
    phone_whatsapp = null,
    cpf_encrypted = null,
    cpf_hash = null,
    birthdate = null,
    is_anonymized = true,
    anonymized_at = now(),
    consent = '{}'::jsonb,
    source_metadata = '{}'::jsonb,
    tags = '{}'::text[],
    updated_at = now()
  where id = p_contact_id and organization_id = p_organization_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('contacts', v_count);

  -- 1b. contact_phones (9043) — os telefones extras, com o `lid` de cada um.
  -- Depois do passo 1: o gatilho de redação das mensagens de grupo, que roda
  -- no `update` acima, ainda precisava lê-los.
  delete from contact_phones
   where organization_id = p_organization_id and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('contact_phones', v_count);

  -- 2. conversations metadata + preview strip
  update conversations set
    metadata = '{}'::jsonb,
    last_message_preview = null,
    last_handoff_reason = null,
    updated_at = now()
  where contact_id = p_contact_id and organization_id = p_organization_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('conversations', v_count);

  -- 3. messages: redact body + null media + strip metadata (preserve status/timestamps/conversation_id)
  update messages set
    body = '[mensagem anonimizada]',
    media_url = null,
    media_mime = null,
    media_size_bytes = null,
    media_storage_path = null,
    media_derived_text = null,
    -- `external_id` guarda o TELEFONE do titular (número no inbound, id do
    -- provider no outbound) e sobrevivia legível na linha que RESTA da
    -- anonimização — a última PII viva do pedido de exclusão. Zerar não quebra
    -- nada que dependa da coluna: o unique (organization_id, external_id)
    -- trata NULL como distinto de todo NULL, a citação (`reply_to_message_id`)
    -- aponta para o id da linha e não para o `external_id`, e o eco do provider
    -- só deduplica mensagem ainda em voo — pedido de exclusão não manda nada.
    external_id = null,
    metadata = '{}'::jsonb,
    updated_at = now()
  where organization_id = p_organization_id
    and conversation_id in (
      select id from conversations
        where contact_id = p_contact_id and organization_id = p_organization_id
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('messages', v_count);

  -- 4. crm_lead_activities — strip payload, metadata E reason (migration 0071).
  update crm_lead_activities set
    payload = '{}'::jsonb,
    metadata = '{}'::jsonb,
    reason = null
  where organization_id = p_organization_id
    and (
      contact_id = p_contact_id
      or lead_id in (
        select lead_id from crm_lead_links
          where target_kind = 'contact'
            and target_id = p_contact_id
            and organization_id = p_organization_id
      )
      or lead_id in (
        select id from crm_leads
          where contact_id = p_contact_id and organization_id = p_organization_id
      )
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('activities', v_count);

  -- 5. crm_leads — strip title/description/custom_fields/source_metadata/tags but PRESERVE pipeline/stage/value
  update crm_leads set
    title = v_anon_label,
    description = null,
    custom_fields = '{}'::jsonb,
    source_metadata = '{}'::jsonb,
    tags = '{}'::text[],
    updated_at = now()
  where organization_id = p_organization_id
    and (
      contact_id = p_contact_id
      or id in (
        select lead_id from crm_lead_links
          where target_kind = 'contact'
            and target_id = p_contact_id
            and organization_id = p_organization_id
      )
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('leads', v_count);
  -- 5b. lead_field_proposals (0772, #3316) — a proposta de campo que a IA leu
  -- num DOCUMENTO (voucher, bilhete, apólice). `trecho` é o texto do documento
  -- sobre a PESSOA e os dois valores são o dado que a IA extraiu: o MESMO
  -- tratamento do `custom_fields` do próprio negócio (passo 5) — campo, status
  -- e decisão PERMANECEM (a fila continua explicável), o conteúdo identificável
  -- sai. Alcança pelo vínculo do negócio com o contato (direto ou pela
  -- `crm_lead_links`), como os passos 4 e 5.
  -- Gate: tests/invariants/cascata-lgpd-nao-encolhe.test.ts (catraca da lista).
  update lead_field_proposals set
    trecho = v_anon_label,
    valor_proposto = null,
    valor_anterior = null,
    motivo_recusa = null,
    updated_at = now()
  where organization_id = p_organization_id
    and (
      lead_id in (
        select id from crm_leads
         where organization_id = p_organization_id
           and contact_id = p_contact_id
      )
      or lead_id in (
        select lead_id from crm_lead_links
         where target_kind = 'contact'
           and target_id = p_contact_id
           and organization_id = p_organization_id
      )
    )
    -- Redação IDEMPOTENTE: a segunda anonimização não deve contar linha de novo
    -- (o `already_anonymized` já barra, mas a condição também protege o rerun
    -- parcial que a 0414 permite).
    and (trecho is distinct from v_anon_label
         or valor_proposto is not null
         or valor_anterior is not null
         or motivo_recusa is not null);
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('lead_field_proposals', v_count);

  -- 6. orders — PRESERVE values + status + timestamps. Strip personal fields from payload jsonb
  --    and replace customer_external_id with null (FK-safe; soft de-link). Keep contact_id null.
  update orders set
    payload = (coalesce(payload, '{}'::jsonb))
      - 'customer'
      - 'customer_name'
      - 'customer_email'
      - 'customer_phone'
      - 'shipping_address'
      - 'billing_address'
      - 'contact_identification',
    customer_external_id = null,
    contact_id = null,
    is_anonymized = true,
    updated_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('orders', v_count);

  -- 6b. crm_proposals (migration 0477, #1504) — PRESERVA número, valores,
  -- itens, datas e status; redige só o que identifica a PESSOA. Ver o
  -- cabeçalho desta migration para o porquê de cada coluna.
  -- O PDF que o cliente recebeu (bucket `propostas`, `<org>/<proposta>.pdf`)
  -- tem o nome dele impresso: redigir as colunas e deixar o arquivo seria
  -- anonimizar a linha e manter o documento. Vai para a mesma fila de expurgo
  -- da mídia (passo 7), com o bucket CERTO — a mensagem que levou o PDF
  -- aponta para o mesmo caminho, mas o passo 7 só enfileira `whatsapp-media`.
  -- Lido ANTES de o passo seguinte zerar `pdf_path`.
  insert into storage_redaction_queue (organization_id, request_id, bucket, object_path)
  select p_organization_id, p_request_id, 'propostas', pdf_path
    from crm_proposals
   where organization_id = p_organization_id
     and contact_id = p_contact_id
     and pdf_path is not null and length(pdf_path) > 0
     -- só arquivo DESTA organização: o expurgo nunca alcança o PDF de outra
     and pdf_path like p_organization_id::text || '/%'
  on conflict (bucket, object_path) do nothing;
  update crm_proposals set
    destinatario_nome = v_anon_label,
    briefing_json = '{}'::jsonb,
    resumo_comercial = null,
    -- o texto do documento como foi montado e como foi editado à mão: é o
    -- conteúdo do PDF, com o mesmo nome dentro.
    rendered_snapshot = null,
    secoes_editadas = null,
    pdf_path = null,
    updated_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('crm_proposals', v_count);

  -- CAMPANHAS: o que foi DITO à pessoa e o endereço para onde foi.
  update campaign_recipients set
    rendered_body = null,
    recipient_address = null,
    variables = '{}'::jsonb,
    last_error_detail = null,
    updated_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('campaign_recipients', v_count);

  -- LISTA DE EXCLUSÃO: solta o vínculo e apaga a cauda do telefone.
  update campaign_suppressions set
    address_tail = null,
    reason = null,
    contact_id = null
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('campaign_suppressions', v_count);

  -- 6c. sales — a comanda SAIU desta cascata (PR #1907, item 1).
  -- Este passo alterava a comanda pelo NOME, e as cinco tabelas da comanda
  -- saíram do baseline para nascerem só na instalação do módulo (ADR-0002
  -- D2/D3): sem o módulo a tabela não existe e a alteração abortava a
  -- ANONIMIZAÇÃO INTEIRA com `relation "sales" does not exist` — 68
  -- ocorrências no CI do #1907 — além de violar a D8 (migration 0485), que
  -- proíbe o núcleo nomear tabela de módulo. A redação da comanda acontece
  -- agora pela SEÇÃO declarada `financeiro/sales` em `modulo_secoes_lgpd`,
  -- que `trg_lgpd_secoes_de_modulo` aplica nos DOIS caminhos de anonimização
  -- (a cascata e a virada `is_anonymized` de `fn_lgpd_anonymize_contact`) —
  -- e pula, sem erro, onde o módulo não está instalado (`to_regclass`), que é
  -- exatamente o contrato.
  -- 6d. conversation_notes (migration 0483, F3 da #1863) — a nota interna é
  -- texto escrito SOBRE a pessoa durante o atendimento, e o anexo dela é mídia
  -- ancorada na conversa: os dois entram no alcance do titular. A 0477 já
  -- mostrou o desenho (arquivo vai para a fila ANTES de a coluna ser zerada).
  -- O bucket é `internal-media`, e não o do passo 7: a nota nunca sobe no
  -- `whatsapp-media` (é o bucket do canal do CLIENTE), e enfileirar o caminho
  -- num bucket onde ele não está deixaria a remoção apontando para o nada —
  -- a mesma falha de não ter anonimizado, um endereço mais para a direita.
  -- Por isso os caminhos de nota também NÃO entram em `v_media_paths`: essa
  -- lista só existe para o passo 7, que enfileira `whatsapp-media`.
  insert into storage_redaction_queue (organization_id, request_id, bucket, object_path)
  select p_organization_id, p_request_id, 'internal-media', n.media_storage_path
    from conversation_notes n
   where n.organization_id = p_organization_id
     and n.conversation_id in (
       select id from conversations
        where contact_id = p_contact_id and organization_id = p_organization_id
     )
     and n.media_storage_path is not null and length(n.media_storage_path) > 0
     and n.media_storage_path like p_organization_id::text || '/%'
  on conflict (bucket, object_path) do nothing;
  update conversation_notes set
    body = '[nota interna anonimizada]',
    media_storage_path = null,
    media_mime = null,
    media_size_bytes = null
  where organization_id = p_organization_id
    and conversation_id in (
      select id from conversations
       where contact_id = p_contact_id and organization_id = p_organization_id
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('conversation_notes', v_count);

  -- 7. enqueue media for async deletion (idempotent via unique (bucket, object_path))
  if array_length(v_media_paths, 1) > 0 then
    insert into storage_redaction_queue (organization_id, request_id, bucket, object_path)
    select p_organization_id, p_request_id, 'whatsapp-media', path
      from unnest(v_media_paths) as path
      where path is not null and length(path) > 0
    on conflict (bucket, object_path) do nothing;
  end if;

  -- 7b. voice_calls — o TELEFONE de quem falou ao telefone (migration 0235).
  update voice_calls set
    peer_phone = v_anon_label,
    owner_user_id = null,
    created_by = null,
    updated_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('voice_calls', v_count);

  update prospecting_candidates set suppression_salt = gen_random_bytes(32)
  where organization_id = p_organization_id
    and (contact_id = p_contact_id
         or (phone is not null
             and regexp_replace(phone, '\D', '', 'g') = any (v_variantes)))
    and suppression_salt is null;
  update prospecting_candidates set
    suppression_place = hmac(convert_to(place_id, 'UTF8'), suppression_salt, 'sha256'),
    suppression_phone = case when phone is null then null
      else hmac(convert_to(phone, 'UTF8'), suppression_salt, 'sha256') end,
    place_id = 'redacted:' || id::text,
    phone = null,
    data = jsonb_build_object('key', 'redacted:' || id::text,
      'name', v_anon_label, 'phone', null, 'website', null,
      'category', null, 'address', null, 'maps_url', null,
      'rating', null, 'reviews', null, 'emails', '[]'::jsonb, 'socials', '[]'::jsonb),
    status = 'skipped', service_boundary = null, error = null, updated_at = now()
  where organization_id = p_organization_id
    and (contact_id = p_contact_id
         or (phone is not null
             and regexp_replace(phone, '\D', '', 'g') = any (v_variantes)));
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('prospecting_candidates', v_count);

  -- agent_cases — o que a IA escreveu SOBRE a pessoa quando travou (migration 0280).
  update agent_cases set
    title = v_anon_label,
    summary = '[resumo anonimizado]',
    blocker = '[bloqueio anonimizado]',
    context_snapshot = '{}'::jsonb
  where organization_id = p_organization_id
    and conversation_id in (
      select id from conversations
        where contact_id = p_contact_id and organization_id = p_organization_id
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('agent_cases', v_count);

  -- agent_case_events — a linha do tempo do caso (migration 0280).
  update agent_case_events set
    body = null,
    metadata = '{}'::jsonb
  where organization_id = p_organization_id
    and case_id in (
      select id from agent_cases
        where organization_id = p_organization_id
          and conversation_id in (
            select id from conversations
              where contact_id = p_contact_id and organization_id = p_organization_id
          )
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('agent_case_events', v_count);

  -- demandas — o assunto do pedido (migration 0280).
  update demandas set
    assunto = null
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('demandas', v_count);

  -- agent_inbox_items — o aviso que leva o texto do caso para a Central (migration 0280/0292).
  update agent_inbox_items set
    status = 'resolved',
    resolved_at = now(),
    body = 'Contato anonimizado.',
    ref_id = null
  where organization_id = p_organization_id
    and kind in ('handoff', 'case_stale', 'aviso_de_caso_nao_entregue')
    and (
      (ref_kind = 'contact' and ref_id = p_contact_id)
      or (ref_kind = 'conversation' and ref_id in (
            select id from conversations
              where contact_id = p_contact_id and organization_id = p_organization_id
          ))
      or (ref_kind = 'agent_case' and ref_id in (
            select id from agent_cases
              where organization_id = p_organization_id
                and conversation_id in (
                  select id from conversations
                    where contact_id = p_contact_id and organization_id = p_organization_id
                )
          ))
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('agent_inbox_items', v_count);

  -- agent_case_chat_messages — a consulta interna da equipe à IA SOBRE o caso (migration 0281).
  update agent_case_chat_messages set
    body = null,
    redacted_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id
    and redacted_at is null;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('agent_case_chat_messages', v_count);

  -- passagens_de_atendimento — o BRIEFING é sobre a pessoa (migration 0291).
  update passagens_de_atendimento set
    body       = v_anon_label,
    title      = null,
    notes      = null,
    content    = null,
    tentativas = '[]'::jsonb
  where organization_id = p_organization_id and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('passagens_de_atendimento', v_count);

  -- entregas_de_aviso_de_caso — o registro do aviso ao suporte (migration 0292).
  update entregas_de_aviso_de_caso set
    erro_detalhe = null
  where organization_id = p_organization_id
    and case_id in (
      select id from agent_cases
        where organization_id = p_organization_id
          and conversation_id in (
            select id from conversations
              where contact_id = p_contact_id and organization_id = p_organization_id
          )
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('entregas_de_aviso_de_caso', v_count);

  -- channel_session_groups.subject — o NOME do grupo, e a FK contact_id aponta
  -- para o placeholder do grupo (contacts.kind = 'whatsapp_group'), nunca para
  -- o titular real sendo anonimizado neste caminho — mas a FK para contacts e o
  -- nome da coluna casam o padrão automático do escopo (migration 0482), e
  -- nulificar não perde nada operacional: número, conversa e liga/desliga ficam.
  update public.channel_session_groups set
    subject = null
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('channel_session_groups', v_count);

  -- 6z. scheduled_messages (migration 1017): a mensagem agendada no chat é o
  --     TEXTO que a empresa ia mandar à pessoa, e `template` guarda os valores
  --     do modelo aprovado. As duas saem de TODA agendada do contato (pelo
  --     contato ou pela conversa dele: `contact_id` é `on delete set null`). A
  --     que ainda não saiu (`agendada`) vira `cancelada`: anonimizado não recebe
  --     mensagem. A LINHA fica (status, horário, quem agendou, `message_id`):
  --     é a trilha do que a equipe fez, sem o conteúdo.
  update public.scheduled_messages set
    body = '[mensagem anonimizada]',
    template = null,
    status = case when status = 'agendada' then 'cancelada' else status end,
    motivo = case when status = 'agendada'
                  then 'Cancelada: o contato foi anonimizado (LGPD).' else motivo end,
    concluida_em = case when status = 'agendada' then now() else concluida_em end,
    updated_at = now()
  where organization_id = p_organization_id
    and (contact_id = p_contact_id
         or conversation_id in (
           select id from conversations
            where contact_id = p_contact_id and organization_id = p_organization_id
         ));
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('scheduled_messages', v_count);

  -- 6y. contact_enrichments (migration 1150): o enriquecimento da EMPRESA do
  --     contato (dado público de pessoa jurídica, colhido no site ou na pesquisa
  --     de empresas). A linha sai inteira: sem o contato identificável, o vínculo
  --     entre a pessoa e a empresa onde ela trabalha é o que ainda a identifica.
  delete from public.contact_enrichments
   where organization_id = p_organization_id
     and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('contact_enrichments', v_count);

  -- 7z. as contagens das seções de módulo (calculadas antes do passo 1); o
  --     núcleo vence numa colisão de nome.
  v_counts := v_secoes || v_counts;

  -- 8. dense audit row
  insert into api_audit_log (organization_id, action, actor_user_id, resource_type, resource_id, metadata, bypassed_rls)
  values (
    p_organization_id,
    'lgpd.redact_executed',
    null,
    'contact',
    p_contact_id,
    jsonb_build_object(
      'cascaded_to', v_counts,
      'media_queued', coalesce(array_length(v_media_paths, 1), 0),
      'request_id', p_request_id
    ),
    true
  );

  return jsonb_build_object(
    'already_anonymized', false,
    'counts', v_counts,
    'media_paths', v_media_paths
  );
end;
$$;

revoke execute on function public.fn_lgpd_cascade_redact_contact(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_lgpd_cascade_redact_contact(uuid, uuid, uuid) to service_role;

notify pgrst, 'reload schema';

-- A trava de MFA na leitura (1006) para esta tabela: no baseline ela vem da varredura do fim do
-- arquivo; quem aplica só as migrations a recebe aqui. Criada só se não existir.
do $hb_1150_mfa$
begin
  if to_regprocedure('public.fn_session_mfa_proven_rls()') is not null
     and not exists (select 1 from pg_policy
                      where polrelid = 'public.contact_enrichments'::regclass
                        and polname = 'sessao_com_prova_de_mfa') then
    execute 'create policy sessao_com_prova_de_mfa on public.contact_enrichments as restrictive for all to authenticated '
            'using ((select public.fn_session_mfa_proven_rls())) with check ((select public.fn_session_mfa_proven_rls()))';
  end if;
end
$hb_1150_mfa$;
