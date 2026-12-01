-- manifest: fn_armazenamento_por_empresa — soma o tamanho dos objetos do Storage por organização (tela Uso da Plataforma); exige storage.objects só em runtime, sem quebrar banco sem Supabase
--
-- Padrão de caminho dos buckets (o 1º segmento é o organization_id em todos):
--   whatsapp-media  `<org>/<conversa>/…`, `<org>/avatars/…`, `<org>/templates/…`
--   ai-policy       `<org>/<blob>.<ext>`
--   internal-media  `<org>/leads/<lead>/<campo>/<anexo>.<ext>`
--   propostas       `<org>/<proposta>.pdf`
--   lgpd-exports    `<org>/<pedido>/…`
--   skill-assets    `<org>/<skill>/<versão>/…` (camada da instalação usa outro prefixo)
--   catalog-photos  `<org>/<produto>/…`
--   org-sounds      `<org>/<tipo>-<uuid>.<ext>`
--   brand-logos     `<org>/<uuid>.<ext>` (camada da instalação usa outro prefixo)
--   bug-reports     sem garantia de prefixo de organização
-- Objeto cujo 1º segmento não é uuid de organização existente soma na linha
-- organization_id = null ("sem empresa").

create or replace function public.fn_armazenamento_por_empresa()
returns table (organization_id uuid, bytes bigint)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  return query execute $q$
    select g.id as organization_id,
           coalesce(sum(coalesce(nullif(o.metadata ->> 'size', ''), '0')::bigint), 0)::bigint as bytes
      from storage.objects o
      left join public.organizations g
        on split_part(o.name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       and g.id::text = split_part(o.name, '/', 1)
     group by g.id
  $q$;
end;
$fn$;

revoke execute on function public.fn_armazenamento_por_empresa() from public, anon, authenticated;
grant execute on function public.fn_armazenamento_por_empresa() to service_role;
