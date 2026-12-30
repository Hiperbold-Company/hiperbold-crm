\set ON_ERROR_STOP on
-- SÓ PARA EMERGÊNCIA. Desfaz a 1320. Nunca executado: testar numa cópia antes.
-- Ordem: PRIMEIRO volte o código, depois rode este arquivo.
-- APAGA qual número alimentava o catálogo de cada empresa. Os produtos ficam como estão, com origem = 'whatsapp'.
begin;
set local lock_timeout = '3s';
drop table if exists public.catalog_whatsapp_sources;
drop function if exists public.fn_catalogo_do_whatsapp_provisionar();
delete from public.modulos_instalados where modulo = 'catalogo_do_whatsapp';
notify pgrst, 'reload schema';
commit;
