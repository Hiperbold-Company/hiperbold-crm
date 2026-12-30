-- Desfaz a 1321: volta a função da 1091. O envio de arquivos pela IA volta a falhar com 23514.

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
