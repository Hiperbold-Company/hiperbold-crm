-- manifest: fn_messages_media_path_da_conversa passa a aceitar a cópia do material da própria organização ({org}/materiais/{material}-{arquivo}); sem isso todo arquivo enviado pela IA falhava com 23514
--
-- `fn_messages_media_path_da_conversa` só aceitava a pasta da conversa e a imagem da campanha (1091).
-- O envio de "Arquivos para enviar" (1241) grava a cópia única do material, `{org}/materiais/{material}-{arquivo}.{ext}`:
-- o INSERT falhava com 23514 e o turno da IA morria sem resposta, nem em texto.
--
-- - Aceita só a forma que o servidor gera (a mesma de `isMaterialMediaPathOwnedBy`), um segmento, de um material
--   EXISTENTE da MESMA organização da mensagem. Nunca "qualquer coisa sob {org}/": segunda barreira, atrás da 1269.
-- - Não exige o material ativo nem o arquivo atual: um reenvio da fila pode chegar depois de a empresa trocar o arquivo.
-- - Segue `security invoker`: quem envia (service_role) tem SELECT em `crm_materiais`; o membro só vê os da organização dele.
-- - O formato é conferido ANTES do cast (lixo vira 23514, não 22P02), e o caminho comum nunca toca a tabela.

create or replace function public.fn_messages_media_path_da_conversa()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
 v_prefixo text := new.organization_id::text || '/' || new.conversation_id::text || '/';
 v_prefixo_campanhas text := new.organization_id::text || '/campanhas/';
 v_prefixo_materiais text := new.organization_id::text || '/materiais/';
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
  if left(new.media_storage_path, length(v_prefixo_materiais)) = v_prefixo_materiais then
   v_resto := substr(new.media_storage_path, length(v_prefixo_materiais) + 1);
   if v_resto ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.][a-z0-9]{1,8}$'
      and exists (
        select 1 from public.crm_materiais m
         where m.id = left(v_resto, 36)::uuid
           and m.organization_id = new.organization_id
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
