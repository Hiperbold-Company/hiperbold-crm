\set ON_ERROR_STOP on
-- SÓ PARA EMERGÊNCIA. PRIMEIRO passo para desfazer a 1320, com o código NOVO ainda no ar.
--
-- Por quê: o catálogo por feed do código antigo enxerga TODO produto com id_externo, sem olhar a origem. Na
-- empresa que tem os dois, a rodada dele desativaria os produtos do WhatsApp. Aqui eles saem do alcance:
-- o id_externo é guardado numa tabela à parte e zerado. Nome, preço, fotos e "ativo" não mudam.
--
-- Ordem inteira: (1) este arquivo; (2) voltar o código; (3) desfazer-1320.sql.
-- Voltar atrás (antes ou depois de voltar o código): religar-1320.sql devolve cada id_externo.

-- Quem seria atingido: empresas com produto do WhatsApp e produto do feed ao mesmo tempo.
select o.id, o.display_name,
       count(*) filter (where p.origem = 'whatsapp') as do_whatsapp,
       count(*) filter (where p.origem <> 'whatsapp') as do_feed
  from public.catalog_products p
  join public.organizations o on o.id = p.organization_id
 where p.id_externo is not null
 group by o.id, o.display_name
having count(*) filter (where p.origem = 'whatsapp') > 0 and count(*) filter (where p.origem <> 'whatsapp') > 0;

begin;
set local lock_timeout = '3s';
-- Desliga a sincronização: sem isto, o cron do código novo leria o catálogo no meio do caminho.
update public.modulos_instalados set estado = 'desligado' where modulo = 'catalogo_do_whatsapp';
create table if not exists public.desfazer_1320_id_externo (
  product_id uuid primary key references public.catalog_products (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  id_externo text not null
);
alter table public.desfazer_1320_id_externo enable row level security;
revoke all on public.desfazer_1320_id_externo from public, anon, authenticated;
insert into public.desfazer_1320_id_externo (product_id, organization_id, id_externo)
  select id, organization_id, id_externo from public.catalog_products
   where origem = 'whatsapp' and id_externo is not null
  on conflict (product_id) do update set id_externo = excluded.id_externo;
update public.catalog_products set id_externo = null where origem = 'whatsapp' and id_externo is not null;
commit;
