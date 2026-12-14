-- manifest: contacts.avatar_source ('whatsapp' | 'manual') marca a foto que a equipe enviou, para o cron de refresh não a sobrescrever (oficial #5751, migration 9663); e o gatilho trg_contato_anonimizado_esquece_a_foto enfileira a foto e zera o ponteiro em toda anonimização, inclusive a do botão da ficha, que a deixava no bucket.
--
-- ─── A COLUNA ──────────────────────────────────────────────────────────────
--
-- A foto do contato chegava por UM caminho só: o cron `contact-avatars` baixa
-- a imagem do WhatsApp e grava em `<org>/avatars/<contato>.jpg`. Com a equipe
-- podendo enviar uma imagem (`POST /api/v1/contacts/{id}/avatar`), o cron
-- precisa saber de quem é a foto: sem a origem, a varredura seguinte reescreveria
-- `avatar_storage_path` e a imagem escolhida de propósito sumiria sozinha.
-- Aditiva e idempotente: default 'whatsapp', que é o estado de toda linha
-- existente. Vocabulário fechado por CHECK.
--
-- ─── O GATILHO ─────────────────────────────────────────────────────────────
--
-- O botão "Anonimizar" da ficha passa por `fn_lgpd_anonymize_contact` →
-- `fn_lgpd_cascade_redact_contact`, e essa função NÃO toca na foto: o ponteiro
-- ficava, o arquivo ficava, e a varredura de órfãos pula todo objeto que um
-- contato ainda aponta — o rosto de quem pediu remoção ficava guardado para
-- sempre. O pedido formal (`lib/lgpd/redact-cascade.ts`) já enfileirava antes da
-- RPC; o botão não.
--
-- Gatilho em vez de reescrever a cascata (~560 linhas, com passos próprios do
-- fork): ele vale para TODO caminho que marque `is_anonymized`, na mesma
-- transação — a linha na fila e o ponteiro zerado nascem juntos ou não nascem.
-- Mesmo desenho de `trg_contato_anonimizado_esquece_a_agenda` (0593).
-- Só o caminho do cron (`<org>/avatars/<contato>.jpg`) e o da foto da equipe
-- (`<org>/avatars/manual/<uuid>.<png|jpg>`) entram na fila; qualquer outra forma
-- só perde o ponteiro — nunca se enfileira arquivo fora da organização da linha.
-- A fila REABRE uma linha terminal do mesmo caminho (o do cron é estável por
-- contato), como faz `enfileirarMidiaNaFila`. Gatilho não faz HTTP: só INSERT.

alter table public.contacts
  add column if not exists avatar_source text not null default 'whatsapp';

alter table public.contacts
  drop constraint if exists contacts_avatar_source_check;

alter table public.contacts
  add constraint contacts_avatar_source_check
  check (avatar_source in ('whatsapp', 'manual'));

comment on column public.contacts.avatar_source is
  'Origem da foto de perfil: whatsapp = baixada pelo cron de refresh (padrão); manual = enviada pela equipe. O cron só revisita quem está em whatsapp.';

-- `contacts` tem grant POR COLUNA (0967/0998, D-216): coluna nova sem o grant
-- abaixo faria todo SELECT que a pede cair em "permission denied" no banco que
-- recebe a migration. O bloco da 0998 no fim do baseline cobre a instalação nova.
grant select (avatar_source), insert (avatar_source), update (avatar_source)
  on table public.contacts to anon, authenticated;

create or replace function public.fn_contato_anonimizado_esquece_a_foto()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.avatar_storage_path = new.organization_id::text || '/avatars/' || new.id::text || '.jpg'
     or new.avatar_storage_path ~ ('^' || new.organization_id::text
        || '/avatars/manual/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg)$') then
    insert into public.storage_redaction_queue (organization_id, request_id, bucket, object_path)
    values (new.organization_id, null, 'whatsapp-media', new.avatar_storage_path)
    on conflict (bucket, object_path) do update
      set status = 'pending',
          attempts = 0,
          processed_at = null,
          error_message = null;
  end if;
  new.avatar_storage_path := null;
  new.avatar_updated_at := now();
  return new;
end;
$$;

revoke execute on function public.fn_contato_anonimizado_esquece_a_foto() from public, anon, authenticated;

drop trigger if exists trg_contato_anonimizado_esquece_a_foto on public.contacts;
create trigger trg_contato_anonimizado_esquece_a_foto
  before insert or update on public.contacts
  for each row
  when (new.is_anonymized is true and new.avatar_storage_path is not null)
  execute function public.fn_contato_anonimizado_esquece_a_foto();
