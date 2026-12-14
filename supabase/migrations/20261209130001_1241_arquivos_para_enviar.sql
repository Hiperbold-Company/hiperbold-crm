-- manifest: Arquivos para enviar (oficial 9222 + 9356 + 9647, #4129/#5326): tabelas crm_materiais e crm_materiais_do_agente com RLS de leitura por organização e escrita só pelo servidor, e o bucket privado crm-materiais (documento, imagem e vídeo até 16 MB; XML fora, porque o navegador o renderiza como documento ativo) — o arquivo pronto da empresa que a IA envia na conversa
--
-- Porte do oficial juntando três migrations num estado final idempotente:
--  - 9222 (#4129): as duas tabelas, o trigger que impede ligar agente e material de
--    organizações diferentes (security definer, agora com pg_temp no search_path),
--    RLS só de SELECT para membros e o bucket privado sem policy em storage.objects;
--  - 9356: XML no bucket — NÃO portado: `application/xml` e `text/xml` o navegador renderiza como documento ativo (auditoria do lote 2);
--  - 9647 (#5326): vídeo MP4/3GP/MOV no bucket e o CHECK de 16 MB para vídeo.
-- O envio pelo agente (send_message com material_id, #4129) NÃO entra neste porte:
-- só o cadastro (tela e rota POST /api/v1/materiais).
--
-- Idempotente: create ... if not exists, policies e triggers recriados com
-- drop ... if exists, bucket com on conflict do update, constraint em bloco DO.

create table if not exists public.crm_materiais (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  -- O nome que a TELA e o MODELO leem. Vazio não serve: material sem nome não
  -- pode ser escolhido por ninguém.
  nome text not null check (length(btrim(nome)) between 1 and 200),
  -- Caminho no bucket crm-materiais: SEMPRE `<organization_id>/<uuid>.<ext>`.
  storage_path text not null,
  mime text not null check (length(btrim(mime)) between 1 and 160),
  -- Bytes do arquivo. Positivo: arquivo vazio não é material. O teto é o do
  -- bucket (50 MB) e o do upload do Inbox — repetido aqui porque a linha pode
  -- ser gravada por fora da rota de upload.
  tamanho bigint not null check (tamanho > 0 and tamanho <= 52428800),
  -- A FRASE para a IA: quando este material deve ser enviado. É o que a
  -- descrição da ferramenta mostra ao modelo, ao lado do id.
  quando_enviar text not null default '',
  -- Legenda sugerida (o texto que acompanha o documento no WhatsApp). O modelo
  -- escreve o `body`; esta coluna é o texto que a empresa já deixou pronto.
  legenda text not null default '',
  ativo boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crm_materiais_caminho_da_organizacao
    check (storage_path like organization_id::text || '/%'),
  constraint crm_materiais_caminho_unico unique (organization_id, storage_path)
);

comment on table public.crm_materiais is
  'Material pronto da empresa (catálogo em PDF, tabela de preços, ficha) que o agente envia na conversa pelo caminho de mídia do handler (#4129). NÃO entra no RAG: é enviado, não lido. A tela de cadastro é Configurações › Arquivos para enviar.';
comment on column public.crm_materiais.storage_path is
  'Caminho em storage/crm-materiais, sempre <organization_id>/<uuid>.<ext>. Quem lê confere o prefixo (lib/materiais/materiais.ts) e o CHECK repete a regra no banco: a cópia por service role não tem RLS.';
comment on column public.crm_materiais.quando_enviar is
  'A frase que o modelo lê na descrição de send_message ao lado do id: em que situação este material deve ser enviado (#4129).';

create index if not exists crm_materiais_da_organizacao
  on public.crm_materiais (organization_id, nome)
  where ativo;

drop trigger if exists trg_crm_materiais_updated_at on public.crm_materiais;
create trigger trg_crm_materiais_updated_at
  before update on public.crm_materiais
  for each row execute function public.fn_set_updated_at();

create table if not exists public.crm_materiais_do_agente (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  agent_id uuid not null references public.ai_agents(id) on delete cascade,
  material_id uuid not null references public.crm_materiais(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (agent_id, material_id)
);

comment on table public.crm_materiais_do_agente is
  'Quais materiais CADA agente pode enviar (#4129). A ferramenta send_message só aceita material_id que esteja aqui E ativo — o mesmo desenho do filtro de dono das fotos do produto.';

create index if not exists crm_materiais_do_agente_por_material
  on public.crm_materiais_do_agente (organization_id, material_id);

-- ── A ligação NÃO atravessa organizações ────────────────────────────────────
--
-- Duas FKs simples deixariam gravar `(org A, agente da org B)` ou
-- `(org A, material da org B)`. A leitura do turno junta por
-- `x.organization_id = m.organization_id`, então a linha torta seria INERTE —
-- mas ficaria lá, e qualquer consulta futura que esquecesse o join por org
-- ligaria o agente de um cliente ao arquivo de outro. O trigger mata a linha
-- na origem, e é barato: só roda no insert.
create or replace function public.fn_crm_materiais_do_agente_da_mesma_org()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (
    select 1 from public.ai_agents a
     where a.id = new.agent_id and a.organization_id = new.organization_id
  ) then
    raise exception 'crm_materiais_do_agente: agente % não é da organização %', new.agent_id, new.organization_id
      using errcode = 'check_violation';
  end if;
  if not exists (
    select 1 from public.crm_materiais m
     where m.id = new.material_id and m.organization_id = new.organization_id
  ) then
    raise exception 'crm_materiais_do_agente: material % não é da organização %', new.material_id, new.organization_id
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_crm_materiais_do_agente_da_mesma_org() from public, anon, authenticated;

drop trigger if exists trg_crm_materiais_do_agente_da_mesma_org on public.crm_materiais_do_agente;
create trigger trg_crm_materiais_do_agente_da_mesma_org
  before insert or update on public.crm_materiais_do_agente
  for each row execute function public.fn_crm_materiais_do_agente_da_mesma_org();

-- ── RLS: membro LÊ; escrita só pelo servidor (service role) ──────────────────
--
-- Leitura por membro: a tela futura e o editor de agente precisam listar os
-- materiais da organização. Escrita NÃO: o upload confere bytes, MIME e tamanho
-- no servidor, e uma linha forjada pelo PostgREST apontaria para um arquivo que
-- ninguém conferiu — o mesmo motivo pelo qual `catalog_products.fotos` só é
-- escrito pela rota de upload.
alter table public.crm_materiais enable row level security;
drop policy if exists tenant_isolation_crm_materiais_select on public.crm_materiais;
create policy tenant_isolation_crm_materiais_select on public.crm_materiais
  for select using (organization_id in (select public.fn_user_org_ids()));
revoke all on public.crm_materiais from public, anon, authenticated;
grant select on public.crm_materiais to authenticated;
grant all on public.crm_materiais to service_role;

alter table public.crm_materiais_do_agente enable row level security;
drop policy if exists tenant_isolation_crm_materiais_do_agente_select on public.crm_materiais_do_agente;
create policy tenant_isolation_crm_materiais_do_agente_select on public.crm_materiais_do_agente
  for select using (organization_id in (select public.fn_user_org_ids()));
revoke all on public.crm_materiais_do_agente from public, anon, authenticated;
grant select on public.crm_materiais_do_agente to authenticated;
grant all on public.crm_materiais_do_agente to service_role;

-- ── A trava de MFA na leitura (D-092, migration 1006) nas duas tabelas novas ──
--
-- O baseline já a recebe pela varredura da 1006 no FIM do arquivo (alcança toda
-- tabela tenant-aware com política permissiva); quem aplica só as migrations a
-- recebe aqui. Mesmo formato da 1150. Criada só se não existir.
do $hb_1241_mfa_materiais$
begin
  if to_regprocedure('public.fn_session_mfa_proven_rls()') is not null
     and not exists (select 1 from pg_policy
                      where polrelid = 'public.crm_materiais'::regclass
                        and polname = 'sessao_com_prova_de_mfa') then
    execute 'create policy sessao_com_prova_de_mfa on public.crm_materiais as restrictive for all to authenticated '
            'using ((select public.fn_session_mfa_proven_rls())) with check ((select public.fn_session_mfa_proven_rls()))';
  end if;
end
$hb_1241_mfa_materiais$;

do $hb_1241_mfa_materiais_do_agente$
begin
  if to_regprocedure('public.fn_session_mfa_proven_rls()') is not null
     and not exists (select 1 from pg_policy
                      where polrelid = 'public.crm_materiais_do_agente'::regclass
                        and polname = 'sessao_com_prova_de_mfa') then
    execute 'create policy sessao_com_prova_de_mfa on public.crm_materiais_do_agente as restrictive for all to authenticated '
            'using ((select public.fn_session_mfa_proven_rls())) with check ((select public.fn_session_mfa_proven_rls()))';
  end if;
end
$hb_1241_mfa_materiais_do_agente$;

-- ── O bucket ────────────────────────────────────────────────────────────────
--
-- A allowlist é a MESMA do upload do Inbox (`DOCUMENT_MIMES`) mais as imagens
-- que a régua de tipo conhece. Duas cópias da lista divergiriam em silêncio; por
-- isso os valores aqui saem daquele mapa, e não de um palpite.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'crm-materiais',
  'crm-materiais',
  false,
  52428800,
  array[
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain',
    'text/csv',
    'application/zip',
    'video/mp4',
    'video/3gpp',
    'video/quicktime'
  ]
)
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ── Vídeo no teto do WhatsApp (oficial 9647/#5326) ──────────────────────────
-- O bucket aceita MP4/3GP/MOV (acima), mas o vídeo tem o teto de 16 MB do
-- WhatsApp, não o do bucket (50 MB): acima disso o provider recusa depois de o
-- arquivo já ter sido copiado. O CHECK repete a régua de lib/materiais/materiais.ts.
-- Bloco DO para drop/add não deixarem a tabela sem guarda no update.sh (sem ON_ERROR_STOP).
do $video5326$
begin
  alter table public.crm_materiais
    drop constraint if exists crm_materiais_video_no_teto_do_whatsapp;
  alter table public.crm_materiais
    add constraint crm_materiais_video_no_teto_do_whatsapp
    check (mime not like 'video/%' or tamanho <= 16777216);
end
$video5326$;
