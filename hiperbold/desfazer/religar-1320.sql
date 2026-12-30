\set ON_ERROR_STOP on
-- Desfaz o desfazer-1320-antes.sql: devolve o id_externo de cada produto do WhatsApp.
-- Rodar com o código NOVO no ar e a 1320 aplicada; depois, religar o módulo em Módulos.
-- Produto cujo id_externo já foi ocupado por outro da mesma empresa fica como está e continua na tabela guardada.
begin;
set local lock_timeout = '3s';
with devolvidos as (
  update public.catalog_products p
     set id_externo = g.id_externo
    from public.desfazer_1320_id_externo g
   where p.id = g.product_id and p.organization_id = g.organization_id
     and p.origem = 'whatsapp' and p.id_externo is null
     and not exists (select 1 from public.catalog_products outro
                      where outro.organization_id = g.organization_id and outro.id_externo = g.id_externo)
  returning p.id
)
delete from public.desfazer_1320_id_externo where product_id in (select id from devolvidos);
commit;
select count(*) as sem_devolver from public.desfazer_1320_id_externo;
