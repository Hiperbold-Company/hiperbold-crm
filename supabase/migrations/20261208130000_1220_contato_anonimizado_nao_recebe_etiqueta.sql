-- manifest: Contato anonimizado (LGPD) não recebe etiqueta nem por chamada direta: fn_contato_adicionar_etiquetas devolve as etiquetas atuais e adicionadas vazio quando contacts.is_anonymized, sem escrever (a guarda morava só no aplicativo).

-- ---- contato anonimizado não recebe etiqueta (migration 1220, fork Hiperbold) ----
-- A anonimização (LGPD) é irreversível: uma etiqueta nova voltaria a contar algo
-- sobre a pessoa. O aplicativo já recusava (`adicionarEtiquetasAoContato`), mas
-- quem chama a função direto (o motor do agente, pelo pool) pulava a guarda.
-- Agora ela mora também AQUI: contato anonimizado devolve as etiquetas que tem e
-- `adicionadas` vazio, sem escrever — nunca nulo, que quem chama leria como
-- "contato não encontrado". Mesmo corpo da 0682 fora disso; mesmos grants.
create or replace function public.fn_contato_adicionar_etiquetas(
  p_org uuid,
  p_contato uuid,
  p_etiquetas text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_antes       text[];
  v_anonimizado boolean;
  v_adicionadas text[];
  v_depois      text[];
begin
  if p_etiquetas is null or cardinality(p_etiquetas) = 0 then
    raise exception 'etiquetas_vazio' using errcode = '22023';
  end if;

  select coalesce(tags, '{}'::text[]), is_anonymized
    into v_antes, v_anonimizado
    from public.contacts
   where organization_id = p_org and id = p_contato
     for update;
  if not found then
    return null;
  end if;

  -- Contato ANONIMIZADO (1220): não ganha etiqueta nenhuma.
  if v_anonimizado is true then
    return jsonb_build_object('tags', to_jsonb(v_antes), 'adicionadas', '[]'::jsonb);
  end if;

  v_adicionadas := array(select unnest(p_etiquetas) except select unnest(v_antes));

  if cardinality(v_adicionadas) = 0 then
    return jsonb_build_object('tags', to_jsonb(v_antes), 'adicionadas', '[]'::jsonb);
  end if;

  update public.contacts
     set tags = coalesce(tags, '{}'::text[])
                || array(select unnest(p_etiquetas) except select unnest(coalesce(tags, '{}'::text[]))),
         updated_at = now()
   where organization_id = p_org and id = p_contato
   returning tags into v_depois;

  return jsonb_build_object(
    'tags', to_jsonb(coalesce(v_depois, '{}'::text[])),
    'adicionadas', to_jsonb(v_adicionadas)
  );
end
$fn$;

revoke all on function public.fn_contato_adicionar_etiquetas(uuid, uuid, text[]) from public, anon, authenticated;
grant execute on function public.fn_contato_adicionar_etiquetas(uuid, uuid, text[]) to service_role;

comment on function public.fn_contato_adicionar_etiquetas(uuid, uuid, text[]) is
  'Acrescenta etiquetas ao contato DENTRO do UPDATE, numa única instrução atômica, e devolve as etiquetas gravadas. '
  'Mesma corrida e mesmo desenho de fn_lead_adicionar_etiquetas, no destino `contato` da add_tag. '
  'Contato anonimizado (LGPD) não ganha etiqueta: devolve as que tem e adicionadas vazio (migration 1220).';

notify pgrst, 'reload schema';
