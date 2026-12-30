\set ON_ERROR_STOP on
-- SÓ PARA EMERGÊNCIA. ÚLTIMO passo para desfazer a 1320.
-- Ordem: (1) desfazer-1320-antes.sql, com o código novo ainda no ar; (2) voltar o código; (3) este arquivo.
-- Pular o passo 1 deixa o catálogo por feed do código antigo desativar os produtos do WhatsApp.
-- APAGA qual número alimentava o catálogo de cada empresa. Os produtos ficam, com origem = 'whatsapp', e a tabela
-- desfazer_1320_id_externo fica: é ela que permite religar.
begin;
set local lock_timeout = '3s';
drop table if exists public.catalog_whatsapp_sources;
drop function if exists public.fn_catalogo_do_whatsapp_provisionar();
delete from public.modulos_instalados where modulo = 'catalogo_do_whatsapp';
notify pgrst, 'reload schema';
commit;
