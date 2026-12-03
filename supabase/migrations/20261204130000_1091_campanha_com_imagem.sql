-- manifest: **Campanha com imagem e intervalo aleatório.** `campaigns` ganha `media_storage_path`, `media_mime`, `media_filename` e `media_size_bytes` (todos nulos ou todos preenchidos; só image/jpeg ou image/png; até 5 MB; caminho preso a `{org}/campanhas/{campanha}/{arquivo}` desta campanha) e `intervalo_variacao_segundos` (default 0, até 86400; maior que 0 só com `intervalo_segundos` >= 60 e `message_mode = text`). `fn_enfileirar_imagens_de_campanha_orfas` (cron `media-retention`, só service_role) põe na fila de remoção a imagem de campanha que nenhuma campanha nem mensagem usa, depois de um dia. Idempotente; apêndice igual no `baseline.sql`.

-- ---- campanha com imagem (migration 1091) ----
--
-- Uma imagem por campanha (JPG ou PNG, até 5 MB, o limite da Meta para imagem) e a FAIXA do
-- intervalo entre envios. Decisão do dono do produto em 18/11; plano aprovado em 03/12.
--
-- ─── 1. A imagem ────────────────────────────────────────────────────────────────────────
--
-- O arquivo mora no bucket `whatsapp-media`, em `{org}/campanhas/{campanha}/{uuid}.{jpg|png}`,
-- gravado pela rota `POST /api/v1/campaigns/:id/media` (caminho gerado no servidor) e ligado à
-- campanha pelo PATCH ao salvar. Os quatro campos andam juntos: ou a campanha tem imagem, com
-- caminho, tipo, nome e tamanho, ou não tem nenhum deles. O caminho fica preso à pasta DESTA
-- campanha nesta organização, como `crm_lead_attachments_storage_path_check`: um caminho de outra
-- organização ou de outra campanha é recusado pelo banco, além da API.
--
-- O tipo é vocabulário fechado (`MIMES_DA_IMAGEM_DA_CAMPANHA`, lib/campanhas/imagem.ts) e tem
-- CHECK próprio, só dele, para o invariante de vocabulário o ler.
--
-- ─── 2. A faixa do intervalo ────────────────────────────────────────────────────────────
--
-- `intervalo_variacao_segundos`: cada envio espera um tempo sorteado em
-- [intervalo_segundos, intervalo_segundos + variação] (`intervaloSorteado`, lib/campanhas/ritmo.ts).
-- 0 = intervalo fixo, o comportamento de toda campanha anterior. Só faz sentido no envio gradual
-- do número por QR (texto livre) e com um mínimo de um minuto, o grão do cron: abaixo disso o
-- sorteio não muda nada. O `intervalo_segundos` existente NÃO é apertado.
--
-- ─── 3. A poda ──────────────────────────────────────────────────────────────────────────
--
-- `fn_enfileirar_imagens_de_campanha_orfas`: põe na `storage_redaction_queue` o arquivo da pasta
-- `campanhas` que nenhuma campanha usa (imagem trocada ou removida que sobrou, upload sem salvar,
-- campanha que não existe mais) nem mensagem alguma, com um dia de carência. Chamada pelo cron
-- `media-retention`. A imagem ATUAL de uma campanha nunca entra: além do `not exists` daqui, o
-- dreno da fila (`lib/lgpd/storage-redaction-queue.ts`) recusa remover o arquivo que ainda é o
-- `media_storage_path` de uma campanha — a retenção de mensagens e a anonimização de um
-- destinatário apontam para o mesmo arquivo, que é de todos os destinatários.
--
-- Idempotente: `add column if not exists`, restrições recriadas por nome dentro de um bloco DO
-- (o `update.sh` reaplica sem ON_ERROR_STOP: ou a troca inteira vale, ou nada muda), dados que
-- violariam a regra corrigidos ANTES de a restrição entrar, `create or replace function`.

alter table public.campaigns
  add column if not exists media_storage_path text,
  add column if not exists media_mime text,
  add column if not exists media_filename text,
  add column if not exists media_size_bytes integer,
  add column if not exists intervalo_variacao_segundos integer not null default 0;

do $hb_1091_campanha_com_imagem$
begin
  -- Auto-cura: linha que violaria alguma regra perde a imagem (nunca a campanha). Só alcança
  -- escrita direta no banco; a API nunca produziu esse estado.
  update public.campaigns
     set media_storage_path = null, media_mime = null, media_filename = null, media_size_bytes = null
   where (media_storage_path is not null or media_mime is not null
          or media_filename is not null or media_size_bytes is not null)
     and not (
       media_storage_path is not null and media_mime is not null
       and media_filename is not null and media_size_bytes is not null
       and media_mime in ('image/jpeg', 'image/png')
       and media_size_bytes between 1 and 5242880
       and media_storage_path ~ ('^' || organization_id::text || '/campanhas/' || id::text
                                 || '/[A-Za-z0-9_-][A-Za-z0-9._-]*$')
     );
  update public.campaigns
     set intervalo_variacao_segundos = 0
   where intervalo_variacao_segundos <> 0
     and not (
       intervalo_variacao_segundos between 0 and 86400
       and intervalo_segundos is not null and intervalo_segundos >= 60
       and message_mode = 'text'
     );

  alter table public.campaigns drop constraint if exists campaigns_media_campos_juntos;
  alter table public.campaigns
    add constraint campaigns_media_campos_juntos check (
      (media_storage_path is null and media_mime is null
       and media_filename is null and media_size_bytes is null)
      or (media_storage_path is not null and media_mime is not null
          and media_filename is not null and media_size_bytes is not null)
    );

  alter table public.campaigns drop constraint if exists campaigns_media_mime_check;
  alter table public.campaigns
    add constraint campaigns_media_mime_check check (
      media_mime is null or media_mime in ('image/jpeg', 'image/png')
    );

  alter table public.campaigns drop constraint if exists campaigns_media_storage_path_check;
  alter table public.campaigns
    add constraint campaigns_media_storage_path_check check (
      media_storage_path is null
      or media_storage_path ~ ('^' || organization_id::text || '/campanhas/' || id::text
                               || '/[A-Za-z0-9_-][A-Za-z0-9._-]*$')
    );

  alter table public.campaigns drop constraint if exists campaigns_media_size_check;
  alter table public.campaigns
    add constraint campaigns_media_size_check check (
      media_size_bytes is null or media_size_bytes between 1 and 5242880
    );

  alter table public.campaigns drop constraint if exists campaigns_intervalo_variacao_check;
  alter table public.campaigns
    add constraint campaigns_intervalo_variacao_check check (
      intervalo_variacao_segundos >= 0 and intervalo_variacao_segundos <= 86400
    );

  -- Variação só com intervalo de pelo menos um minuto e no texto livre. `intervalo_segundos`
  -- nulo daria NULL na comparação (e o CHECK passaria): por isso o `is not null` explícito.
  alter table public.campaigns drop constraint if exists campaigns_variacao_exige_intervalo_e_texto;
  alter table public.campaigns
    add constraint campaigns_variacao_exige_intervalo_e_texto check (
      intervalo_variacao_segundos = 0
      or (intervalo_segundos is not null and intervalo_segundos >= 60 and message_mode = 'text')
    );
end
$hb_1091_campanha_com_imagem$;

comment on column public.campaigns.media_storage_path is
  'Imagem da campanha no bucket whatsapp-media, em {org}/campanhas/{campanha}/{arquivo}. Gravada pela rota de upload e ligada pelo PATCH. No QR vai como imagem com o texto de legenda; no oficial, como cabeçalho do modelo (link assinado na hora do envio). Migration 1091.';
comment on column public.campaigns.media_mime is
  'image/jpeg ou image/png, lido dos bytes do arquivo (nunca do que o navegador declara). Migration 1091.';
comment on column public.campaigns.media_filename is
  'Nome original da imagem, só para exibir. Migration 1091.';
comment on column public.campaigns.media_size_bytes is
  'Tamanho do arquivo, até 5 MB (o limite da Meta para imagem). Migration 1091.';
comment on column public.campaigns.intervalo_variacao_segundos is
  'Faixa do intervalo: cada envio espera um tempo sorteado em [intervalo_segundos, intervalo_segundos + variação]. 0 = intervalo fixo. Só no texto livre e com intervalo de pelo menos 60 s. Migration 1091.';

create or replace function public.fn_enfileirar_imagens_de_campanha_orfas(p_limite integer default 500)
returns jsonb
language plpgsql
security definer
set search_path = public, storage, pg_temp
as $$
declare
  v_lim integer := greatest(1, least(coalesce(p_limite, 500), 5000));
  v_imagens integer := 0;
begin
  -- Arquivo da pasta `{org}/campanhas/…` que nenhuma campanha usa e nenhuma mensagem aponta.
  -- O dia de carência cobre o upload que sobe ANTES do PATCH que o liga (é a ordem da tela).
  -- Linha da fila EM CURSO segura o caminho; `deleted`/`skipped` não (mesma regra da
  -- `fn_enfileirar_midia_vencida`, passo 2).
  with orfas as (
    select o.name as caminho, split_part(o.name, '/', 1)::uuid as org
      from storage.objects o
     where o.bucket_id = 'whatsapp-media'
       and o.created_at < now() - interval '1 day'
       and split_part(o.name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       and split_part(o.name, '/', 2) = 'campanhas'
       and exists (select 1 from public.organizations g where g.id::text = split_part(o.name, '/', 1))
       and not exists (select 1 from public.campaigns c where c.media_storage_path = o.name)
       and not exists (select 1 from public.messages m where m.media_storage_path = o.name)
       and not exists (
         select 1 from public.storage_redaction_queue q
          where q.bucket = 'whatsapp-media' and q.object_path = o.name
            and q.status not in ('deleted', 'skipped')
       )
     limit v_lim
  ), fila as (
    insert into public.storage_redaction_queue (organization_id, bucket, object_path)
    select org, 'whatsapp-media', caminho from orfas
    on conflict (bucket, object_path) do update
      set status = 'pending',
          attempts = 0,
          enqueued_at = now(),
          processed_at = null,
          error_message = null
      where storage_redaction_queue.status in ('deleted', 'skipped')
    returning 1
  )
  select count(*) into v_imagens from fila;
  return jsonb_build_object('imagens_de_campanha', v_imagens);
end;
$$;

revoke execute on function public.fn_enfileirar_imagens_de_campanha_orfas(integer) from public, anon, authenticated;
grant execute on function public.fn_enfileirar_imagens_de_campanha_orfas(integer) to service_role;

comment on function public.fn_enfileirar_imagens_de_campanha_orfas(integer) is
  '1091: enfileira na storage_redaction_queue a imagem de campanha ({org}/campanhas/…) que nenhuma campanha usa e nenhuma mensagem aponta, com um dia de carência. Chamada pelo cron media-retention. Só service_role executa.';

-- ─── 4. A mensagem da campanha aponta para a imagem dela (gatilho D-149) ─────────────────
--
-- `fn_messages_media_path_da_conversa` (gatilhos `trg_messages_media_path_insert/update`) só
-- aceitava `{org}/{conversa}/…`, e a mensagem da campanha por QR grava em `media_storage_path` a
-- imagem da campanha (`{org}/campanhas/{campanha}/{arquivo}`): o INSERT falhava com 23514 e todo
-- destinatário virava `send_exception`. A função continua aceitando o prefixo da conversa
-- exatamente como antes e passa a aceitar TAMBÉM o caminho que é a imagem ATUAL de uma campanha
-- da MESMA organização da mensagem — um segmento só depois da pasta, com a mesma normalização.
-- Nunca "qualquer coisa sob {org}/": o membro grava `messages` pelo PostgREST.
--
-- Fica `security invoker`, como era: a consulta a `campaigns` passa pela permissão de quem
-- insere. O service role (a rodada da campanha) ignora a RLS e tem SELECT; o membro só enxerga
-- campanhas das próprias organizações (`campaigns_select`), e a mensagem já é presa à organização
-- dele pela RLS de `messages` e pelo prefixo `{new.organization_id}/`. Sem SELECT, a consulta
-- erra (42501) e a gravação é recusada do mesmo jeito. Definer não acrescentaria nada além de
-- superfície. A ordem importa: o caminho comum (conversa) nunca toca `campaigns`, e o uuid é
-- conferido pelo formato ANTES do cast (lixo vira 23514, não 22P02).

create or replace function public.fn_messages_media_path_da_conversa()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
 v_prefixo text := new.organization_id::text || '/' || new.conversation_id::text || '/';
 v_prefixo_campanhas text := new.organization_id::text || '/campanhas/';
 v_resto text;
begin
 if strpos(new.media_storage_path, chr(92)) = 0
    and strpos(new.media_storage_path, '%') = 0
    and new.media_storage_path !~ '[[:cntrl:]]'
    and new.media_storage_path !~ '//'
    and new.media_storage_path !~ '(^|/)\.\.?(/|$)'
 then
  if left(new.media_storage_path, length(v_prefixo)) = v_prefixo then
   return new;
  end if;
  if left(new.media_storage_path, length(v_prefixo_campanhas)) = v_prefixo_campanhas then
   v_resto := substr(new.media_storage_path, length(v_prefixo_campanhas) + 1);
   if v_resto ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-][A-Za-z0-9._-]*$'
      and exists (
        select 1 from public.campaigns c
         where c.id = split_part(v_resto, '/', 1)::uuid
           and c.organization_id = new.organization_id
           and c.media_storage_path = new.media_storage_path
      )
   then
    return new;
   end if;
  end if;
 end if;
 raise exception 'media_storage_path fora do prefixo organization_id/conversation_id' using errcode = '23514';
end
$$;
revoke all on function public.fn_messages_media_path_da_conversa() from public, anon, authenticated;
