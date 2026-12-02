-- 1063, cadências de e-mail: schema e funções do módulo opcional (fork Hiperbold, Fase 9 / E1).
-- manifest: Cadências de e-mail como módulo opcional de tabela (porte do oficial, migrations 9249 e 9251 numa só, ADR-0002): fn_cadencias_provisionar cria email_cadences, email_cadence_enrollments, email_cadence_events, email_cadence_suppressions e email_cadence_recipients só quando o módulo é instalado; leitura de inscrições e eventos pela visibilidade do negócio (fn_can_view_lead); descadastro pelo hash do e-mail (HMAC com pimenta da instalação em private.app_secrets, semeada aqui) e pelo contato, que a anonimização desvincula, que vale com o módulo desligado; funções de inscrição, reserva de envio (chave por empresa), abertura consentida, tarefa e redação LGPD; o apêndice do baseline leva só as funções.
--
-- Porte adaptado das migrations 9249 e 9251 do oficial, já no ESTADO FINAL (a 9251 redefine a provisionadora
-- inteira e substitui fn_cadencia_reservar_envio e fn_cadencia_descadastrar(uuid,uuid), que aqui nunca nascem).
-- As tabelas NÃO entram no baseline para todos: nascem na provisionadora, quando o módulo é INSTALADO na
-- instância (ADR-0002). A 9313 do oficial (fn_lead_scope) fica de fora: o fork usa fn_can_view_lead.
-- O gatilho de supressão usa search_path public,pg_temp (regra 1008 do fork) em vez do '' do oficial.
-- Idempotente: create or replace, if not exists, on conflict, drop trigger if exists.

-- Hash do e-mail NORMALIZADO (lower + btrim, a mesma forma de
-- contacts.email_normalized), por organização: HMAC-SHA256 do endereço com a
-- chave (pimenta da instalação || id da organização), e bcrypt (custo 8) por
-- fora, com sal derivado da mesma chave. Determinístico, porque a supressão é
-- procurada por igualdade.
--
-- A pimenta é segredo da INSTALAÇÃO guardado no banco, no mesmo cofre das
-- chaves de cifra (private.app_secrets, schema sem grant; só função security
-- definer lê), e é semeada aqui mesmo, uma vez, com valor aleatório: quem
-- calcula o hash roda dentro do Postgres (inscrever, reservar o envio, o
-- backfill e o gatilho de troca de e-mail), e segredo de variável de ambiente
-- não chega a gatilho. NUNCA regerar a linha: toda supressão deixaria de casar.
--
-- O que ela protege: quem conhece só o id da empresa (ou lê as tabelas pela
-- REST com a service key, que não alcança o schema private) não recalcula o
-- hash de um endereço. O que ela NÃO protege: um dump completo do banco leva a
-- pimenta junto; aí sobra o custo do bcrypt, um por palpite e por organização
-- (confirmar endereço conhecido, nunca enumerar os suprimidos). O SHA-256 do
-- HMAC antes do bcrypt evita o corte de 72 bytes. Sem a pimenta, LANÇA: hash
-- null faria a reserva não achar a supressão e enviar a quem saiu.
create schema if not exists private;
create table if not exists private.app_secrets (
  name text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
revoke all on schema private from public;
revoke all on all tables in schema private from public;
insert into private.app_secrets (name, value)
  values ('cadencia_email_pimenta', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
  on conflict (name) do nothing;

create or replace function public.fn_cadencia_hash_do_email(p_organization_id uuid, p_email text)
returns text language plpgsql stable strict security definer set search_path = public, extensions, private, pg_temp as $hash$
declare v_pimenta text; v_chave text;
begin
  if btrim(p_email) = '' then return null; end if;
  select value into v_pimenta from private.app_secrets where name = 'cadencia_email_pimenta';
  if v_pimenta is null or length(v_pimenta) < 32 then raise exception 'cadencia_pimenta_ausente'; end if;
  v_chave := v_pimenta || ':' || p_organization_id::text;
  return crypt(
    encode(hmac(lower(btrim(p_email)), v_chave, 'sha256'), 'hex'),
    '$2a$08$' || substr(translate(encode(hmac('cadencias:sal', v_chave, 'sha256'), 'base64'), '+', '.'), 1, 22)
  );
end $hash$;
revoke execute on function public.fn_cadencia_hash_do_email(uuid,text) from public,anon,authenticated;
grant execute on function public.fn_cadencia_hash_do_email(uuid,text) to service_role;

create or replace function public.fn_cadencias_provisionar()
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
create table if not exists public.email_cadences (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  status text not null default 'rascunho',
  configuracao jsonb not null default '{}'::jsonb,
  passos jsonb not null default '[]'::jsonb,
  -- Revisão monotônica compartilhada por conteúdo/configuração/status. A API
  -- compara esta revisão ao editar/ativar: uma leitura velha não grava depois.
  versao integer not null default 1,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint email_cadences_status_check check (status in ('rascunho','ativa','pausada')),
  constraint email_cadences_name_check check (btrim(name) <> ''),
  constraint email_cadences_passos_array check (jsonb_typeof(passos) = 'array'),
  constraint email_cadences_config_object check (jsonb_typeof(configuracao) = 'object')
);

create index if not exists idx_email_cadences_org_status
  on public.email_cadences (organization_id, status, updated_at desc);

comment on table public.email_cadences is
  'Cadência de e-mail (sequência por lead). configuracao/passos seguem o schema de lib/cadencias/schemas.ts.';

create table if not exists public.email_cadence_enrollments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  cadence_id uuid not null references public.email_cadences(id) on delete cascade,
  lead_id uuid not null references public.crm_leads(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  status text not null default 'ativa',
  motivo_parada text,
  origem text not null default 'manual',
  inscrito_por uuid references auth.users(id) on delete set null,
  rastreio_consentido boolean not null default false,
  consentimento_em timestamptz,
  envio_pendente_passo_id text,
  -- Id do PRÓXIMO passo a executar (null = não há mais passos: conclui).
  passo_atual_id text,
  proximo_em timestamptz not null default now(),
  -- Trava otimista da rodada: quem reivindica a linha grava até quando é dono.
  processando_ate timestamptz,
  processamento_id uuid,
  ultimo_email_em timestamptz,
  ultimo_email_passo_id text,
  emails_enviados integer not null default 0,
  aberturas integer not null default 0,
  aberturas_ultimo_email integer not null default 0,
  cliques integer not null default 0,
  primeira_abertura_em timestamptz,
  ultima_abertura_em timestamptz,
  ultimo_clique_em timestamptz,
  tentativas integer not null default 0,
  ultimo_erro text,
  concluida_em timestamptz,
  parada_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint email_cadence_enrollments_status_check check (status in ('ativa','concluida','parada')),
  constraint email_cadence_enrollments_origem_check check (origem in ('manual','tag')),
  constraint email_cadence_enrollments_motivo_check check (
    motivo_parada is null or motivo_parada in (
      'respondeu','bounce','descadastro','ganho_ou_perdido','manual','sem_email','falha'
    )
  ),
  constraint email_cadence_enrollments_parada_consistente check (
    (status = 'parada') = (motivo_parada is not null)
  ),
  constraint email_cadence_enrollments_unica unique (cadence_id, lead_id)
);

alter table public.email_cadence_enrollments add column if not exists rastreio_consentido boolean not null default false;
alter table public.email_cadence_enrollments add column if not exists consentimento_em timestamptz;
alter table public.email_cadence_enrollments add column if not exists envio_pendente_passo_id text;
alter table public.email_cadence_enrollments add column if not exists aberturas_ultimo_email integer not null default 0;
alter table public.email_cadence_enrollments add column if not exists processamento_id uuid;

-- A pergunta do worker: quais inscrições ativas já venceram.
create index if not exists idx_email_cadence_enrollments_vencidas
  on public.email_cadence_enrollments (proximo_em)
  where status = 'ativa';
create index if not exists idx_email_cadence_enrollments_lead
  on public.email_cadence_enrollments (organization_id, lead_id);
create index if not exists idx_email_cadence_enrollments_cadencia
  on public.email_cadence_enrollments (cadence_id, status, created_at desc);

create table if not exists public.email_cadence_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  cadence_id uuid not null references public.email_cadences(id) on delete cascade,
  enrollment_id uuid not null references public.email_cadence_enrollments(id) on delete cascade,
  lead_id uuid not null references public.crm_leads(id) on delete cascade,
  tipo text not null,
  passo_id text,
  ator_user_id uuid references auth.users(id) on delete set null,
  metadata jsonb default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint email_cadence_events_tipo_check check (tipo in (
    'inscrito','reinscrito','email_enviado','email_falhou','aberto','clicado',
    'descadastrou','ramo_sim','ramo_nao','tarefa_criada','parada','concluida','limite_diario_atingido'
  ))
);

alter table public.email_cadence_events alter column metadata drop not null;

create index if not exists idx_email_cadence_events_cadencia
  on public.email_cadence_events (cadence_id, created_at desc);
create index if not exists idx_email_cadence_events_inscricao
  on public.email_cadence_events (enrollment_id, created_at desc);

-- Supressão do descadastro fora da inscrição, pelo ENDEREÇO e pelo contato.
-- Nenhuma FK que a apague com o negócio, a cadência ou a inscrição; cascata só
-- da organização. O contato é ponteiro com `on delete set null`: apagar o
-- contato não leva a recusa junto (o hash do endereço fica), e enquanto ele
-- existe o ponteiro cobre a troca de e-mail do mesmo contato. A fusão de
-- contatos reponta o ponteiro para o principal (pelo catálogo de FKs) e o hash
-- segue valendo para o endereço que ficou na lápide.
create table if not exists public.email_cadence_suppressions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  email_hash text,
  contact_id uuid references public.contacts(id) on delete set null,
  origem text not null,
  created_at timestamptz not null default now(),
  constraint email_cadence_suppressions_origem_check check (origem in ('link','backfill'))
);

create index if not exists idx_email_cadence_suppressions_email
  on public.email_cadence_suppressions (organization_id, email_hash) where email_hash is not null;
create index if not exists idx_email_cadence_suppressions_contato
  on public.email_cadence_suppressions (contact_id) where contact_id is not null;

comment on table public.email_cadence_suppressions is
  'Endereço (hash por organização, fn_cadencia_hash_do_email) e contato que pediram para não receber cadências desta organização. Escrita só por fn_cadencia_descadastrar e pelo backfill; lida por fn_cadencia_inscrever e fn_cadencia_reservar_destinatario.';

-- Destinatário de cada envio: o link de descadastro carrega só o id desta
-- linha, e ela não cai com o negócio (a inscrição vira null), então o clique
-- depois de o negócio sumir ainda sabe qual endereço suprimir.
create table if not exists public.email_cadence_recipients (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  email_hash text not null,
  contact_id uuid references public.contacts(id) on delete set null,
  enrollment_id uuid references public.email_cadence_enrollments(id) on delete set null,
  passo_id text,
  created_at timestamptz not null default now()
);
alter table public.email_cadence_recipients add column if not exists passo_id text;

create index if not exists idx_email_cadence_recipients_contato
  on public.email_cadence_recipients (contact_id) where contact_id is not null;
create index if not exists idx_email_cadence_recipients_inscricao
  on public.email_cadence_recipients (enrollment_id) where enrollment_id is not null;

comment on table public.email_cadence_recipients is
  'Um registro por e-mail de cadência reservado para envio: organização, hash do endereço, contato, inscrição e passo. É o que os tokens do link de descadastro e do pixel identificam (só o id desta linha). A anonimização do contato zera contact_id; o hash fica e mantém a supressão.';

-- Backfill idempotente: descadastros gravados só na linha da inscrição viram
-- supressão do contato com o hash do e-mail dele, e supressões sem hash ganham
-- o hash do e-mail atual do contato. Reaplicar não duplica nem regrava.
insert into public.email_cadence_suppressions (organization_id, email_hash, contact_id, origem, created_at)
  select e.organization_id, public.fn_cadencia_hash_do_email(e.organization_id, c.email), e.contact_id,
         'backfill', min(coalesce(e.parada_em, e.updated_at))
    from public.email_cadence_enrollments e
    join public.contacts c on c.id = e.contact_id and c.organization_id = e.organization_id
   where e.motivo_parada = 'descadastro'
     and not exists (select 1 from public.email_cadence_suppressions s
                      where s.organization_id = e.organization_id and s.contact_id = e.contact_id)
   group by e.organization_id, e.contact_id, c.email;
update public.email_cadence_suppressions s
   set email_hash = public.fn_cadencia_hash_do_email(s.organization_id, c.email)
  from public.contacts c
 where s.email_hash is null and c.id = s.contact_id and c.organization_id = s.organization_id
   and btrim(coalesce(c.email, '')) <> '';

-- ═══ RLS ═══
-- Policy e ON em linhas distintas: compatibilidade real com update.sh<=v1.63.0
-- (mesmo contrato da provisionadora0619, issue1906); RLS será provada instalada.
-- SELECT das inscrições e dos eventos segue a visibilidade do NEGÓCIO
-- (fn_can_view_lead, como crm_lead_activities); a sequência, ao tenant.
-- Escrita só pelo servidor (service_role), que filtra `organization_id`
-- manualmente a partir de `requireRole()`.
alter table public.email_cadences enable row level security;
alter table public.email_cadence_enrollments enable row level security;
alter table public.email_cadence_events enable row level security;
-- Sem policy: só o servidor (service_role) lê e grava a supressão e o destinatário.
alter table public.email_cadence_suppressions enable row level security;
alter table public.email_cadence_recipients enable row level security;

drop policy if exists email_cadences_select on public.email_cadences;
create policy email_cadences_select
  on public.email_cadences
  for select to authenticated using (
    (organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin()
  );

drop policy if exists email_cadence_enrollments_select on public.email_cadence_enrollments;
create policy email_cadence_enrollments_select
  on public.email_cadence_enrollments
  for select to authenticated using (
    ((organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin())
    and exists (
      select 1 from public.crm_leads l
       where l.id = email_cadence_enrollments.lead_id
         and l.organization_id = email_cadence_enrollments.organization_id
         and public.fn_can_view_lead(l.organization_id, l.owner_user_id)
    )
  );

drop policy if exists email_cadence_events_select on public.email_cadence_events;
create policy email_cadence_events_select
  on public.email_cadence_events
  for select to authenticated using (
    ((organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin())
    and exists (
      select 1 from public.crm_leads l
       where l.id = email_cadence_events.lead_id
         and l.organization_id = email_cadence_events.organization_id
         and public.fn_can_view_lead(l.organization_id, l.owner_user_id)
    )
  );

revoke all on public.email_cadences from anon, authenticated;
revoke all on public.email_cadence_enrollments from anon, authenticated;
revoke all on public.email_cadence_events from anon, authenticated;
revoke all on public.email_cadence_suppressions from anon, authenticated;
revoke all on public.email_cadence_recipients from anon, authenticated;
grant select on public.email_cadences to authenticated;
grant select on public.email_cadence_enrollments to authenticated;
grant select on public.email_cadence_events to authenticated;
grant all on public.email_cadences to service_role;
grant all on public.email_cadence_enrollments to service_role;
grant all on public.email_cadence_events to service_role;
grant all on public.email_cadence_suppressions to service_role;
grant all on public.email_cadence_recipients to service_role;

  -- Sem fn_proteger_modulo_provisionado(): ela refaz as policies de suporte de TODA tabela de
  -- organização (drop/create policy = AccessExclusiveLock em ~80 tabelas do núcleo) e a instalação
  -- pela tela esperava cada leitura em curso até estourar o statement_timeout de 8 s (57014). As
  -- cinco tabelas já nascem protegidas acima, na mesma transação: RLS ligada, policies próprias,
  -- nada para anon e só leitura para authenticated (sem escrita, a trava de suporte não se aplica).
  -- Prova: tests/invariants/cadencias-instalacao-sem-trava-no-nucleo.test.ts.

end;
$f$;
revoke execute on function public.fn_cadencias_provisionar() from public, anon, authenticated;
grant execute on function public.fn_cadencias_provisionar() to service_role;

-- Registro declarativo existe sem instalar as tabelas (D8/0619). A cascata
-- consulta to_regclass e só alcança o módulo quando ele está instalado.
insert into public.modulo_secoes_lgpd (modulo,tabela,ligacao,colunas,colunas_rotulo)
  values
    ('cadencias','email_cadence_enrollments','organization_id = $1 and contact_id = $2',array['ultimo_erro'],'{}'::text[]),
    ('cadencias','email_cadence_events','organization_id = $1 and enrollment_id in (select id from public.email_cadence_enrollments where organization_id = $1 and contact_id = $2)',array['metadata'],'{}'::text[])
  on conflict (modulo,tabela) do update set ligacao=excluded.ligacao,colunas=excluded.colunas,colunas_rotulo=excluded.colunas_rotulo;

-- Escrita atômica da chave da empresa; não sobrescreve routing/branding etc.
create or replace function public.fn_cadencias_configurar(p_organization_id uuid,p_enabled boolean)
returns boolean language plpgsql set search_path=public,pg_temp as $configurar$
begin
  if p_enabled is null then raise exception 'cadencia_invalid_configuration'; end if;
  update public.organizations set settings=jsonb_set(coalesce(settings,'{}'::jsonb),'{cadencias}',
    (case when jsonb_typeof(settings->'cadencias')='object' then settings->'cadencias' else '{}'::jsonb end)
      || jsonb_build_object('enabled',p_enabled),true)
    where id=p_organization_id;
  return found;
end $configurar$;
revoke execute on function public.fn_cadencias_configurar(uuid,boolean) from public,anon,authenticated;
grant execute on function public.fn_cadencias_configurar(uuid,boolean) to service_role;

-- Inscrição, reserva e descadastro serializam pela linha CANÔNICA do contato e
-- depois por uma trava transacional do endereço (organização + hash), sempre
-- nesta ordem: o descadastro de um endereço espera a inscrição de OUTRO
-- contato com o mesmo endereço, e vice-versa. A supressão vale se o contato OU
-- o endereço atual dele estiverem suprimidos.
create or replace function public.fn_cadencia_inscrever(p_organization_id uuid,p_cadence_id uuid,p_lead_id uuid,p_actor uuid,p_rastreio_consentido boolean)
returns jsonb language plpgsql set search_path=public,pg_temp as $inscrever$
declare v_status text; v_contato record; v_inscricao record; v_hash text;
begin
  if to_regclass('public.email_cadence_enrollments') is null then raise exception 'cadencia_modulo_indisponivel'; end if;
  if not exists(select 1 from public.modulos_instalados where modulo='cadencias' and estado='ativo')
    or not exists(select 1 from public.organizations where id=p_organization_id and public.fn_org_operante(id) and settings->'cadencias'->'enabled'='true'::jsonb)
    then raise exception 'cadencia_modulo_indisponivel'; end if;
  -- A pausa/exclusão espera o INSERT terminar; uma inscrição não passa pela
  -- leitura de "ativa" e só nasce depois de a pausa já ter concluído.
  select status into v_status from public.email_cadences
    where organization_id=p_organization_id and id=p_cadence_id for share;
  if not found then raise exception 'cadencia_nao_encontrada'; end if;
  if v_status <> 'ativa' then raise exception 'cadencia_estado_invalido'; end if;
  select c.* into v_contato from public.contacts c join public.crm_leads l
    on l.contact_id=c.id and l.organization_id=c.organization_id
    where l.id=p_lead_id and l.organization_id=p_organization_id and c.organization_id=p_organization_id
    for update of c;
  if not found then raise exception 'cadencia_lead_indisponivel'; end if;
  if v_contato.email is null or btrim(v_contato.email)='' then raise exception 'cadencia_sem_email'; end if;
  -- Mesmos vetos da guarda canônica: ausência de grant NÃO é recusa. Os
  -- valores não verdadeiros de JSON seguem a leitura de recusouMarketing().
  if v_contato.is_anonymized or v_contato.is_blocked or v_contato.is_personal
    or coalesce(v_contato.consent->'marketing'->'declined_at','null'::jsonb)
      not in ('null'::jsonb,'false'::jsonb,'0'::jsonb,'""'::jsonb)
    then raise exception 'cadencia_contato_restrito'; end if;
  v_hash := public.fn_cadencia_hash_do_email(p_organization_id, v_contato.email);
  perform pg_advisory_xact_lock(hashtextextended(p_organization_id::text||':'||v_hash, 0));
  if exists(select 1 from public.email_cadence_suppressions where organization_id=p_organization_id
    and (contact_id=v_contato.id or email_hash=v_hash)) then raise exception 'cadencia_descadastrado'; end if;
  insert into public.email_cadence_enrollments(organization_id,cadence_id,lead_id,contact_id,status,origem,inscrito_por,rastreio_consentido,consentimento_em)
    values(p_organization_id,p_cadence_id,p_lead_id,v_contato.id,'ativa','manual',p_actor,coalesce(p_rastreio_consentido,false),case when p_rastreio_consentido then now() else null end)
    returning * into v_inscricao;
  insert into public.email_cadence_events(organization_id,cadence_id,enrollment_id,lead_id,tipo,ator_user_id)
    values(p_organization_id,p_cadence_id,v_inscricao.id,p_lead_id,'inscrito',p_actor);
  return jsonb_build_object('id',v_inscricao.id,'lead_id',v_inscricao.lead_id,'contact_id',v_inscricao.contact_id,
    'status',v_inscricao.status,'origem',v_inscricao.origem,'proximo_em',v_inscricao.proximo_em,'created_at',v_inscricao.created_at);
end $inscrever$;
revoke execute on function public.fn_cadencia_inscrever(uuid,uuid,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.fn_cadencia_inscrever(uuid,uuid,uuid,uuid,boolean) to service_role;

-- Claim do lote com snapshot DEVOLVIDO PELO UPDATE, não o SELECT anterior do
-- chamador. SKIP LOCKED e ordem estável seguem as filas canônicas do produto.
-- Empresas/cadências desligadas saem ANTES do LIMIT: não tomam o lugar das ativas.
-- Divisão justa (fork Hiperbold, difere do oficial): no máximo 10 inscrições por
-- organização por rodada, e o lote de 50 é preenchido em rodízio (a 1ª de cada
-- empresa, depois a 2ª…). Uma empresa com fila grande não monopoliza a rodada.
-- O teto diário por empresa é do motor (CADENCIA_LIMITE_EMAILS_POR_DIA).
create or replace function public.fn_cadencias_reivindicar(p_agora timestamptz)
returns jsonb language plpgsql set search_path=public,pg_temp as $reivindicar$
declare v_lote jsonb;
begin
  if p_agora is null then raise exception 'cadencia_invalid_clock'; end if;
  if to_regclass('public.email_cadence_enrollments') is null
    or not exists(select 1 from public.modulos_instalados where modulo='cadencias' and estado='ativo') then return '[]'::jsonb; end if;
  with ranqueadas as (
    select e.id, e.proximo_em,
           row_number() over (partition by e.organization_id order by e.proximo_em, e.id) as posicao
      from public.email_cadence_enrollments e
      join public.email_cadences c on c.id=e.cadence_id and c.organization_id=e.organization_id
      join public.organizations o on o.id=e.organization_id
      where e.status='ativa' and e.proximo_em<=p_agora
        and (e.processando_ate is null or e.processando_ate<p_agora)
        and c.status='ativa' and public.fn_org_operante(o.id)
        and o.settings->'cadencias'->'enabled'='true'::jsonb
  ), escolhidas as (
    select id from ranqueadas where posicao<=10
      order by posicao, proximo_em, id limit 50
  ), prontas as materialized (
    -- A trava revalida o estado: entre a escolha e a trava outro worker pode ter tomado a linha.
    select e.id from public.email_cadence_enrollments e join escolhidas s on s.id=e.id
      where e.status='ativa' and e.proximo_em<=p_agora
        and (e.processando_ate is null or e.processando_ate<p_agora)
      for update of e skip locked
  ), tomadas as (
    update public.email_cadence_enrollments e set processando_ate=p_agora+interval '3 minutes',processamento_id=gen_random_uuid()
      from prontas p where e.id=p.id returning e.*
  ) select coalesce(jsonb_agg(to_jsonb(tomadas)),'[]'::jsonb) into v_lote from tomadas;
  return v_lote;
end $reivindicar$;
revoke execute on function public.fn_cadencias_reivindicar(timestamptz) from public,anon,authenticated;
grant execute on function public.fn_cadencias_reivindicar(timestamptz) to service_role;

-- Última autorização do efeito: mesma trava de contato e de endereço,
-- supressão revalidada, propriedade do claim comparada, e o destinatário
-- registrado na mesma transação. Devolve o id do destinatário (o que vai no
-- link de descadastro) e o endereço a usar, lido sob a trava: o e-mail sai
-- para o mesmo endereço cujo hash foi conferido e registrado.
-- Teto de envio POR EMPRESA (decisão do fork, difere do balde único da instalação
-- do oficial): a reserva já recebe e trava pela organização (p_organization_id); o
-- teto diário (CADENCIA_LIMITE_EMAILS_POR_DIA, padrão 60) é aplicado pelo motor
-- antes desta chamada, com a chave da organização. Esta função não conta envios.
create or replace function public.fn_cadencia_reservar_destinatario(p_organization_id uuid,p_enrollment_id uuid,p_processamento_id uuid,p_passo_id text)
returns jsonb language plpgsql set search_path=public,pg_temp as $reservar$
declare v_contato record; v_hash text; v_destinatario uuid;
begin
  if to_regclass('public.email_cadence_recipients') is null then raise exception 'cadencia_modulo_indisponivel'; end if;
  select c.* into v_contato from public.contacts c join public.email_cadence_enrollments e
    on e.contact_id=c.id and e.organization_id=c.organization_id
    where e.organization_id=p_organization_id and e.id=p_enrollment_id for update of c;
  if not found then raise exception 'cadencia_contato_restrito'; end if;
  if v_contato.is_anonymized or v_contato.is_blocked or v_contato.is_personal
    or v_contato.email is null or btrim(v_contato.email)=''
    or coalesce(v_contato.consent->'marketing'->'declined_at','null'::jsonb)
      not in ('null'::jsonb,'false'::jsonb,'0'::jsonb,'""'::jsonb)
    then raise exception 'cadencia_contato_restrito'; end if;
  v_hash := public.fn_cadencia_hash_do_email(p_organization_id, v_contato.email);
  perform pg_advisory_xact_lock(hashtextextended(p_organization_id::text||':'||v_hash, 0));
  if exists(select 1 from public.email_cadence_suppressions where organization_id=p_organization_id
    and (contact_id=v_contato.id or email_hash=v_hash)) then raise exception 'cadencia_descadastrado'; end if;
  if not exists(select 1 from public.modulos_instalados where modulo='cadencias' and estado='ativo')
    or not exists(select 1 from public.organizations where id=p_organization_id and public.fn_org_operante(id) and settings->'cadencias'->'enabled'='true'::jsonb)
    then raise exception 'cadencia_modulo_indisponivel'; end if;
  update public.email_cadence_enrollments e set envio_pendente_passo_id=p_passo_id
    where e.organization_id=p_organization_id and e.id=p_enrollment_id and e.status='ativa'
      and e.processamento_id=p_processamento_id and e.envio_pendente_passo_id is null
      and exists(select 1 from public.email_cadences c where c.organization_id=p_organization_id and c.id=e.cadence_id and c.status='ativa');
  if not found then raise exception 'cadencia_claim_lost'; end if;
  insert into public.email_cadence_recipients(organization_id,email_hash,contact_id,enrollment_id,passo_id)
    values(p_organization_id,v_hash,v_contato.id,p_enrollment_id,p_passo_id) returning id into v_destinatario;
  return jsonb_build_object('destinatario_id',v_destinatario,'email',v_contato.email);
end $reservar$;
revoke execute on function public.fn_cadencia_reservar_destinatario(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.fn_cadencia_reservar_destinatario(uuid,uuid,uuid,text) to service_role;

-- Efeito de tarefa e recibo do passo na MESMA transação. Repetir após perder
-- o retorno/avanço devolve a tarefa já criada; não grava outra no CRM.
create or replace function public.fn_cadencia_criar_tarefa(p_organization_id uuid,p_enrollment_id uuid,p_processamento_id uuid,p_passo_id text,p_titulo text,p_due_date timestamptz,p_assigned_to uuid)
returns jsonb language plpgsql set search_path=public,pg_temp as $tarefa$
declare v_inscricao record; v_task_id uuid; v_tarefa record;
begin
  if to_regclass('public.email_cadence_enrollments') is null then raise exception 'cadencia_modulo_indisponivel'; end if;
  select * into v_inscricao from public.email_cadence_enrollments where organization_id=p_organization_id
    and id=p_enrollment_id and processamento_id=p_processamento_id and status='ativa' for update;
  if not found then raise exception 'cadencia_claim_lost'; end if;
  select (metadata->>'task_id')::uuid into v_task_id from public.email_cadence_events
    where organization_id=p_organization_id and enrollment_id=p_enrollment_id and passo_id=p_passo_id and tipo='tarefa_criada' limit 1;
  if found then
    select id,title,due_date,priority,lead_id,contact_id into v_tarefa from public.crm_tasks where organization_id=p_organization_id and id=v_task_id;
    return jsonb_build_object('criada_agora',false,'tarefa',case when found then to_jsonb(v_tarefa) else null end);
  end if;
  insert into public.crm_tasks(organization_id,title,due_date,priority,status,lead_id,contact_id,assigned_to,created_by)
    values(p_organization_id,p_titulo,p_due_date,'medium','pending',v_inscricao.lead_id,v_inscricao.contact_id,p_assigned_to,null)
    returning id,title,due_date,priority,lead_id,contact_id into v_tarefa;
  insert into public.email_cadence_events(organization_id,cadence_id,enrollment_id,lead_id,tipo,passo_id,metadata)
    values(p_organization_id,v_inscricao.cadence_id,p_enrollment_id,v_inscricao.lead_id,'tarefa_criada',p_passo_id,jsonb_build_object('task_id',v_tarefa.id));
  return jsonb_build_object('criada_agora',true,'tarefa',to_jsonb(v_tarefa));
end $tarefa$;
revoke execute on function public.fn_cadencia_criar_tarefa(uuid,uuid,uuid,text,text,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.fn_cadencia_criar_tarefa(uuid,uuid,uuid,text,text,timestamptz,uuid) to service_role;

-- Funções compilam mesmo antes da instalação (ADR0002 D7).
create or replace function public.fn_cadencia_registrar_abertura(p_enrollment_id uuid,p_organization_id uuid,p_passo_id text)
returns boolean language plpgsql set search_path = public,pg_temp as $abertura$
declare v_inscricao record;
begin
  if to_regclass('public.email_cadence_enrollments') is null then return false; end if;
  if not exists(select 1 from public.modulos_instalados where modulo='cadencias' and estado='ativo')
    or not exists(select 1 from public.organizations where id=p_organization_id and public.fn_org_operante(id) and settings->'cadencias'->'enabled'='true'::jsonb) then return false; end if;
  -- Pixel recarregado não infla: trava a inscrição e conta no máximo uma
  -- abertura por inscrição e passo a cada hora (duas cargas paralelas não somam duas).
  perform 1 from public.email_cadence_enrollments where id=p_enrollment_id and organization_id=p_organization_id for update;
  if exists(select 1 from public.email_cadence_events where organization_id=p_organization_id and enrollment_id=p_enrollment_id
    and passo_id is not distinct from p_passo_id and tipo='aberto' and created_at > now() - interval '1 hour') then return false; end if;
  update public.email_cadence_enrollments e set aberturas=e.aberturas+1,
    aberturas_ultimo_email=e.aberturas_ultimo_email+case when e.ultimo_email_passo_id=p_passo_id then 1 else 0 end,
    primeira_abertura_em=coalesce(e.primeira_abertura_em,now()),ultima_abertura_em=now()
  where e.id=p_enrollment_id and e.organization_id=p_organization_id and e.rastreio_consentido
    and e.status='ativa' and e.motivo_parada is distinct from 'descadastro'
    and exists(select 1 from public.contacts c where c.id=e.contact_id and c.organization_id=p_organization_id and not c.is_anonymized)
  returning * into v_inscricao;
  if not found then return false; end if;
  insert into public.email_cadence_events(organization_id,cadence_id,enrollment_id,lead_id,tipo,passo_id)
  values(p_organization_id,v_inscricao.cadence_id,v_inscricao.id,v_inscricao.lead_id,'aberto',p_passo_id);
  return true;
end $abertura$;
revoke execute on function public.fn_cadencia_registrar_abertura(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.fn_cadencia_registrar_abertura(uuid,uuid,text) to service_role;

-- Grava a supressão do endereço do destinatário (e do contato, se ainda
-- existe, com o hash do e-mail ATUAL dele quando difere do que recebeu o
-- envio: o ponteiro some quando o contato é apagado, o hash fica) e
-- interrompe as inscrições ativas desse contato. Resolve tudo pelo
-- destinatário do envio, que sobrevive ao negócio e à inscrição apagados.
-- Devolve null quando o destinatário não existe (organização apagada, módulo
-- sem tabelas): a rota responde erro, nunca sucesso sem supressão gravada.
-- Clique repetido não cria evento nem supressão extra (suprimido_agora=false).
-- Não consulta o estado do módulo nem a chave da empresa: com o módulo `desligado`
-- (migration 1016) ou a empresa desligada, o descadastro continua gravando a supressão.
create or replace function public.fn_cadencia_descadastrar(p_destinatario_id uuid)
returns jsonb language plpgsql set search_path=public,pg_temp as $descadastro$
declare v_dest record; v_nova boolean := false; v_linha record; v_total integer := 0; v_email_atual text; v_hash text;
begin
  if to_regclass('public.email_cadence_recipients') is null then return null; end if;
  select * into v_dest from public.email_cadence_recipients where id=p_destinatario_id;
  if not found then return null; end if;
  -- Mesma trava da inscrição, e da anonimização canônica do contato.
  if v_dest.contact_id is not null then
    select email into v_email_atual from public.contacts where organization_id=v_dest.organization_id and id=v_dest.contact_id for update;
  end if;
  -- As travas de endereço em ordem fixa: outro descadastro com os dois
  -- endereços trocados não cruza com este.
  for v_hash in
    select distinct h from unnest(array[v_dest.email_hash, public.fn_cadencia_hash_do_email(v_dest.organization_id, v_email_atual)]) h
     where h is not null order by h
  loop
    perform pg_advisory_xact_lock(hashtextextended(v_dest.organization_id::text||':'||v_hash, 0));
    if not exists(select 1 from public.email_cadence_suppressions where organization_id=v_dest.organization_id
      and email_hash=v_hash and contact_id is not distinct from v_dest.contact_id) then
      insert into public.email_cadence_suppressions(organization_id,email_hash,contact_id,origem)
        values(v_dest.organization_id,v_hash,v_dest.contact_id,'link');
      v_nova := true;
    end if;
  end loop;
  for v_linha in
    update public.email_cadence_enrollments set status='parada',motivo_parada='descadastro',
      rastreio_consentido=false,processando_ate=null,processamento_id=null,parada_em=now(),updated_at=now()
    where organization_id=v_dest.organization_id
      and ((status='ativa' and contact_id=v_dest.contact_id) or id=v_dest.enrollment_id)
      and motivo_parada is distinct from 'descadastro'
    returning id,cadence_id,lead_id
  loop
    insert into public.email_cadence_events(organization_id,cadence_id,enrollment_id,lead_id,tipo)
      values(v_dest.organization_id,v_linha.cadence_id,v_linha.id,v_linha.lead_id,'descadastrou');
    v_total := v_total+1;
  end loop;
  return jsonb_build_object('organization_id',v_dest.organization_id,'suprimido_agora',v_nova,'inscricoes_paradas',v_total);
end $descadastro$;
revoke execute on function public.fn_cadencia_descadastrar(uuid) from public,anon,authenticated;
grant execute on function public.fn_cadencia_descadastrar(uuid) to service_role;

-- A anonimização revoga rastreio e encerra filas antes do próximo envio, sem
-- apagar do histórico o motivo de quem já tinha parado (descadastro inclusive):
-- status e motivo mudam só na inscrição ativa; rastreio e erro, em todas.
-- E desfaz o vínculo contato <-> hash do e-mail antigo: destinatários e
-- supressões perdem o contact_id. O hash sozinho mantém a supressão (a
-- reinscrição do mesmo endereço em outro contato segue recusada) e o link
-- antigo de descadastro funcionando. Supressão sem hash ganha o do e-mail que
-- o contato tinha (old.email, ainda presente neste gatilho); sem e-mail
-- nenhum, ela não suprime nada e sai.
create or replace function public.fn_cadencias_redigir_titular()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $redacao$
declare v_hash text;
begin
  if new.is_anonymized and not old.is_anonymized and to_regclass('public.email_cadence_enrollments') is not null then
    update public.email_cadence_enrollments set status='parada',motivo_parada='sem_email',parada_em=now()
    where organization_id=new.organization_id and contact_id=new.id and status='ativa';
    update public.email_cadence_enrollments set rastreio_consentido=false,ultimo_erro=null,processando_ate=null,processamento_id=null
    where organization_id=new.organization_id and contact_id=new.id;
    if to_regclass('public.email_cadence_suppressions') is not null then
      if exists(select 1 from public.email_cadence_suppressions
                 where organization_id=new.organization_id and contact_id=new.id and email_hash is null) then
        v_hash := public.fn_cadencia_hash_do_email(new.organization_id, old.email);
        if v_hash is not null then
          update public.email_cadence_suppressions set email_hash=v_hash
            where organization_id=new.organization_id and contact_id=new.id and email_hash is null;
        else
          delete from public.email_cadence_suppressions
            where organization_id=new.organization_id and contact_id=new.id and email_hash is null;
        end if;
      end if;
      update public.email_cadence_suppressions set contact_id=null
        where organization_id=new.organization_id and contact_id=new.id;
      update public.email_cadence_recipients set contact_id=null
        where organization_id=new.organization_id and contact_id=new.id;
    end if;
  end if;
  return new;
end $redacao$;
revoke execute on function public.fn_cadencias_redigir_titular() from public,anon,authenticated,service_role;
drop trigger if exists trg_cadencias_redigir_titular on public.contacts;
create trigger trg_cadencias_redigir_titular after update of is_anonymized on public.contacts
for each row execute function public.fn_cadencias_redigir_titular();

-- O ponteiro do contato cobre a troca de e-mail só enquanto o contato existe.
-- Quando o contato suprimido troca de e-mail, o endereço novo ganha hash; antes
-- de o contato ser apagado, o endereço corrente também. Sem HTTP: só grava a
-- supressão, com a mesma trava de endereço das funções acima. Apagar a
-- organização apaga os contatos em cascata: aí não há o que guardar.
create or replace function public.fn_cadencias_suprimir_email_do_contato()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $suprimir$
declare v_contato public.contacts := case when tg_op='DELETE' then old else new end; v_hash text;
begin
  -- Conferências em comandos separados: sem o módulo a tabela não existe, e uma
  -- expressão só seria planejada inteira. O bcrypt só roda para contato suprimido.
  if to_regclass('public.email_cadence_suppressions') is null then return v_contato; end if;
  if not exists(select 1 from public.email_cadence_suppressions where contact_id=v_contato.id)
    or not exists(select 1 from public.organizations where id=v_contato.organization_id) then return v_contato; end if;
  v_hash := public.fn_cadencia_hash_do_email(v_contato.organization_id, v_contato.email);
  if v_hash is null then return v_contato; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_contato.organization_id::text||':'||v_hash, 0));
  insert into public.email_cadence_suppressions(organization_id,email_hash,contact_id,origem)
    select s.organization_id, v_hash, case when tg_op='DELETE' then null else v_contato.id end, s.origem
      from public.email_cadence_suppressions s
     where s.organization_id=v_contato.organization_id and s.contact_id=v_contato.id
       and not exists(select 1 from public.email_cadence_suppressions x
                       where x.organization_id=v_contato.organization_id and x.email_hash=v_hash)
     order by s.created_at limit 1;
  return v_contato;
end $suprimir$;
revoke execute on function public.fn_cadencias_suprimir_email_do_contato() from public,anon,authenticated,service_role;
drop trigger if exists trg_cadencias_suprimir_email_do_contato on public.contacts;
create trigger trg_cadencias_suprimir_email_do_contato before update of email or delete on public.contacts
for each row execute function public.fn_cadencias_suprimir_email_do_contato();

do $reaplicar$ begin
  if exists(select 1 from public.modulos_instalados where modulo='cadencias') then
    perform public.fn_cadencias_provisionar();
  end if;
end $reaplicar$;
