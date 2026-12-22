-- manifest: Anonimizar alcança a cadeia inteira de fichas unidas: o nome, o e-mail e o telefone da ficha absorvida em qualquer nível saem também do negócio de outra pessoa, e o botão numa ficha já anonimizada redige a absorvida que ficou com os dados. O prazo de 120 s das duas funções é mantido. A ficha que reúne outras não é excluída por uma sessão: soltaria as unidas com os dados.

-- Os corpos são os da 1294 (cascata e o passo do que é de outra pessoa) e o último de
-- `fn_lgpd_anonymize_contact`, com o que está marcado (1310). As conferências de papel,
-- suporte e código em duas etapas do botão não mudam. Nenhuma linha muda ao aplicar.

create or replace function public.fn_lgpd_tirar_titular_do_que_e_de_outro(
  p_org uuid, p_contato uuid, p_nomes text[], p_emails text[], p_telefones text[]
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_negocios uuid[];
  v_outro record;
  v_padroes text[];
  v_conversas uuid[];
  v_mensagens uuid[] := '{}';
  v_ids uuid[];
  v_cartoes uuid[] := '{}';
  v_cartao record;
  v_padrao_tel text;
  v_corpo text;
  v_emails text[];
  v_telefones text[];
  v_vizinhos uuid[];
  v_da_casa text[];
  v_de_opcao text[];
  v_de_pessoa text[];
  v_textos int := 0;
  v_vinculos int;
  v_n int;
begin
  select coalesce(array_agg(distinct k.lead_id), '{}') into v_negocios
    from public.crm_lead_links k
   where k.organization_id = p_org
     and k.target_kind = 'contact'
     and k.target_id = p_contato
     and k.lead_id not in (select public.fn_lgpd_negocios_do_titular(p_org, p_contato));

  -- As outras pessoas desses negócios: o contato principal e os demais vinculados. A ficha
  -- que uma fusão absorveu no titular, em qualquer nível, é ele mesmo (1310).
  select coalesce(array_agg(c.id), '{}') into v_vizinhos
    from public.contacts c
   where c.organization_id = p_org
     and c.id <> p_contato
     and c.is_merged_into is distinct from p_contato
     and c.id not in (select public.fn_lgpd_fichas_absorvidas(p_org, p_contato))
     and c.id in (
       select l.contact_id from public.crm_leads l
        where l.organization_id = p_org and l.id = any(v_negocios)
       union
       select k.target_id from public.crm_lead_links k
        where k.organization_id = p_org and k.lead_id = any(v_negocios) and k.target_kind = 'contact');

  -- E-mail e telefone que também são de uma delas, e o número da própria empresa, ficam:
  -- no texto e nos cartões.
  v_emails := array(
    select e from unnest(p_emails) e
     where not exists (select 1 from public.contacts c
                        where c.organization_id = p_org and c.id = any(v_vizinhos)
                          and lower(btrim(c.email)) = lower(btrim(e))));
  v_telefones := array(
    select t from unnest(p_telefones) t
    except
    select v from (
      select cs.phone_number as n from public.channel_sessions cs where cs.organization_id = p_org
      union all
      select c.phone_number from public.contacts c where c.organization_id = p_org and c.id = any(v_vizinhos)
      union all
      select cp.phone_number from public.contact_phones cp
       where cp.organization_id = p_org and cp.contact_id = any(v_vizinhos)) x,
      unnest(public.fn_telefone_variantes(x.n)) v
     where x.n is not null);
  v_padrao_tel := public.fn_lgpd_padrao_de_telefones(v_telefones);

  if cardinality(v_negocios) > 0 then
    -- Nomes da equipe, da empresa e das conexões.
    select array_agg(n) into v_da_casa from (
      select u.raw_user_meta_data->>'full_name' as n
        from public.user_organizations m
        join auth.users u on u.id = m.user_id
       where m.organization_id = p_org
      union all
      select unnest(array[o.legal_name, o.display_name]) from public.organizations o where o.id = p_org
      union all
      select cs.display_name from public.channel_sessions cs where cs.organization_id = p_org) x;
    with campos as (
      select lower(d.key) as chave, d.type as tipo, coalesce(d.label, '') as rotulo
        from public.custom_field_definitions d where d.organization_id = p_org
      union all
      select lower(f->>'key'), f->>'type', coalesce(f->>'label', '')
        from public.crm_pipelines cp,
             jsonb_array_elements(case when jsonb_typeof(cp.settings->'fields') = 'array' then cp.settings->'fields' else '[]'::jsonb end) f
       where cp.organization_id = p_org
    )
    select array_agg(distinct chave) filter (where tipo in ('select', 'multiselect', 'searchable_select')),
           array_agg(distinct chave) filter (where tipo in ('text', 'textarea')
             and translate(chave, '_', ' ') || ' ' || lower(rotulo) ~
                 '(nome|name|njuge|espos|marid|mulher|parceir|companheir|noiv|namorad|\ms[oó]ci[oa]|\mpai\M|\mm[aã]e\M|filh|\mirm|pessoa|indicad|respons|contato|titular|comprador|fiador|dependente)'
             and translate(chave, '_', ' ') || ' ' || lower(rotulo) !~
                 '(empre|produto|cidade|bairro|\mrua|condom|edif|loja|im[oó]ve|projeto|curso|plano|fantasia|social)')
      into v_de_opcao, v_de_pessoa from campos;
  end if;
  v_de_opcao := coalesce(v_de_opcao, '{}');
  v_de_pessoa := coalesce(v_de_pessoa, '{}');

  -- O CARTÃO de contato do titular, enviado ou recebido na conversa de QUALQUER
  -- pessoa da organização. A mensagem fica, e os cartões de outras pessoas nela também.
  -- Antes da troca de texto: ela tiraria do cartão o telefone que diz de quem ele é.
  for v_cartao in
    select m.id, m.conversation_id, m.body, m.created_at,
           (m.metadata->'shared_contact'->>'contact_id' = p_contato::text
            or regexp_replace(coalesce(m.metadata->'shared_contact'->>'phone_number', ''), '\D', '', 'g') = any (v_telefones)
           ) is true as no_metadado
      from public.messages m
      left join public.conversations c on c.id = m.conversation_id and c.organization_id = m.organization_id
     where m.organization_id = p_org
       and m.type = 'contact'
       and c.contact_id is distinct from p_contato
       and (m.metadata->'shared_contact'->>'contact_id' = p_contato::text
            or regexp_replace(coalesce(m.metadata->'shared_contact'->>'phone_number', ''), '\D', '', 'g') = any (v_telefones)
            or (m.body like '%BEGIN:VCARD%' and m.body ~ v_padrao_tel))
  loop
    v_corpo := case when v_cartao.body like '%BEGIN:VCARD%'
                    then public.fn_lgpd_cartoes_sem_titular(v_cartao.body, v_telefones, '[contato anonimizado]')
                    else '[contato anonimizado]' end;
    continue when v_corpo is not distinct from v_cartao.body and not v_cartao.no_metadado;
    update public.messages m set
      body = v_corpo,
      metadata = case when v_cartao.no_metadado
                      then jsonb_set(m.metadata, '{shared_contact}', '{"name":"[contato anonimizado]"}'::jsonb)
                      else m.metadata end,
      updated_at = now()
    where m.organization_id = p_org and m.id = v_cartao.id;
    -- A prévia da conversa cuja última mensagem é o cartão mostra o nome do primeiro.
    if v_corpo like '[contato anonimizado]%' then
      update public.conversations c set
        last_message_preview = '[contato anonimizado]',
        updated_at = now()
      where c.organization_id = p_org and c.id = v_cartao.conversation_id
        and c.last_message_preview like 'Contato: %'
        and not exists (select 1 from public.messages u
                         where u.organization_id = p_org and u.conversation_id = c.id and u.created_at > v_cartao.created_at);
    end if;
    v_cartoes := v_cartoes || v_cartao.id;
  end loop;
  v_textos := v_textos + cardinality(v_cartoes);
  v_mensagens := v_mensagens || v_cartoes;

  for v_outro in
    select l.contact_id as id, c.name, c.display_name, c.address_book_name
      from public.crm_leads l
      left join public.contacts c on c.id = l.contact_id and c.organization_id = l.organization_id
     where l.organization_id = p_org and l.id = any(v_negocios)
     group by l.contact_id, c.name, c.display_name, c.address_book_name
  loop
    -- O negócio e o que está preso a ele.
    select coalesce(array_agg(l.id), '{}') into v_ids
      from public.crm_leads l
     where l.organization_id = p_org and l.id = any(v_negocios)
       and l.contact_id is not distinct from v_outro.id;

    -- O que também é do contato principal, de outra pessoa vinculada, da equipe ou da
    -- própria empresa não é trocado.
    v_padroes := public.fn_lgpd_padroes_do_titular(p_nomes,
      v_emails, v_telefones,
      array[v_outro.name, v_outro.display_name, v_outro.address_book_name]
        || coalesce(v_da_casa, '{}')
        || array(select n from public.crm_lead_links k
                   join public.contacts c on c.id = k.target_id and c.organization_id = k.organization_id,
                        unnest(array[c.name, c.display_name, c.address_book_name]) n
                  where k.organization_id = p_org and k.lead_id = any(v_ids)
                    and k.target_kind = 'contact' and k.target_id = any(v_vizinhos)));
    continue when v_padroes[1] is null and v_padroes[2] is null;

    update public.crm_leads l set
      title = public.fn_lgpd_texto_sem_titular(l.title, v_padroes),
      description = public.fn_lgpd_texto_sem_titular(l.description, v_padroes),
      custom_fields = public.fn_lgpd_campos_sem_titular(l.custom_fields, v_padroes, v_de_opcao, v_de_pessoa),
      source_metadata = public.fn_lgpd_json_sem_titular(l.source_metadata, v_padroes),
      updated_at = now()
    where l.organization_id = p_org and l.id = any(v_ids)
      and (public.fn_lgpd_texto_sem_titular(l.title, v_padroes) is distinct from l.title
           or public.fn_lgpd_texto_sem_titular(l.description, v_padroes) is distinct from l.description
           or public.fn_lgpd_campos_sem_titular(l.custom_fields, v_padroes, v_de_opcao, v_de_pessoa) is distinct from l.custom_fields
           or public.fn_lgpd_json_sem_titular(l.source_metadata, v_padroes) is distinct from l.source_metadata);
    get diagnostics v_n = row_count; v_textos := v_textos + v_n;

    -- A atividade com `contact_id` do titular já saiu inteira no passo 4.
    update public.crm_lead_activities a set
      payload = public.fn_lgpd_json_sem_titular(a.payload, v_padroes),
      metadata = public.fn_lgpd_json_sem_titular(a.metadata, v_padroes),
      reason = public.fn_lgpd_texto_sem_titular(a.reason, v_padroes)
    where a.organization_id = p_org and a.lead_id = any(v_ids)
      and (public.fn_lgpd_json_sem_titular(a.payload, v_padroes) is distinct from a.payload
           or public.fn_lgpd_json_sem_titular(a.metadata, v_padroes) is distinct from a.metadata
           or public.fn_lgpd_texto_sem_titular(a.reason, v_padroes) is distinct from a.reason);
    get diagnostics v_n = row_count; v_textos := v_textos + v_n;

    update public.lead_field_proposals p set
      trecho = public.fn_lgpd_texto_sem_titular(p.trecho, v_padroes),
      valor_proposto = case when lower(p.campo) = any (v_de_opcao) then p.valor_proposto else public.fn_lgpd_json_sem_titular(p.valor_proposto, v_padroes) end,
      valor_anterior = case when lower(p.campo) = any (v_de_opcao) then p.valor_anterior else public.fn_lgpd_json_sem_titular(p.valor_anterior, v_padroes) end,
      motivo_recusa = public.fn_lgpd_texto_sem_titular(p.motivo_recusa, v_padroes),
      updated_at = now()
    where p.organization_id = p_org and p.lead_id = any(v_ids)
      and (public.fn_lgpd_texto_sem_titular(p.trecho, v_padroes) is distinct from p.trecho
           or case when lower(p.campo) = any (v_de_opcao) then p.valor_proposto else public.fn_lgpd_json_sem_titular(p.valor_proposto, v_padroes) end is distinct from p.valor_proposto
           or case when lower(p.campo) = any (v_de_opcao) then p.valor_anterior else public.fn_lgpd_json_sem_titular(p.valor_anterior, v_padroes) end is distinct from p.valor_anterior
           or public.fn_lgpd_texto_sem_titular(p.motivo_recusa, v_padroes) is distinct from p.motivo_recusa);
    get diagnostics v_n = row_count; v_textos := v_textos + v_n;

    update public.crm_tasks t set
      title = public.fn_lgpd_texto_sem_titular(t.title, v_padroes),
      description = public.fn_lgpd_texto_sem_titular(t.description, v_padroes)
    where t.organization_id = p_org and t.lead_id = any(v_ids)
      and (public.fn_lgpd_texto_sem_titular(t.title, v_padroes) is distinct from t.title
           or public.fn_lgpd_texto_sem_titular(t.description, v_padroes) is distinct from t.description);
    get diagnostics v_n = row_count; v_textos := v_textos + v_n;

    continue when v_outro.id is null;

    -- As conversas de A, as notas da equipe e os resumos que a IA guarda sobre A.
    select coalesce(array_agg(c.id), '{}') into v_conversas
      from public.conversations c
     where c.organization_id = p_org and c.contact_id = v_outro.id;

    with trocadas as (
      update public.messages m set
        body = public.fn_lgpd_texto_sem_titular(m.body, v_padroes),
        media_derived_text = public.fn_lgpd_texto_sem_titular(m.media_derived_text, v_padroes),
        updated_at = now()
      where m.organization_id = p_org and m.conversation_id = any(v_conversas)
        and (public.fn_lgpd_texto_sem_titular(m.body, v_padroes) is distinct from m.body
             or public.fn_lgpd_texto_sem_titular(m.media_derived_text, v_padroes) is distinct from m.media_derived_text)
      returning m.id
    )
    select v_mensagens || coalesce(array_agg(id), '{}'), v_textos + count(*)::int
      into v_mensagens, v_textos from trocadas;

    update public.conversations c set
      last_message_preview = public.fn_lgpd_texto_sem_titular(c.last_message_preview, v_padroes),
      last_handoff_reason = public.fn_lgpd_texto_sem_titular(c.last_handoff_reason, v_padroes),
      updated_at = now()
    where c.organization_id = p_org and c.id = any(v_conversas)
      and (public.fn_lgpd_texto_sem_titular(c.last_message_preview, v_padroes) is distinct from c.last_message_preview
           or public.fn_lgpd_texto_sem_titular(c.last_handoff_reason, v_padroes) is distinct from c.last_handoff_reason);
    get diagnostics v_n = row_count; v_textos := v_textos + v_n;

    update public.conversation_notes n set
      body = public.fn_lgpd_texto_sem_titular(n.body, v_padroes)
    where n.organization_id = p_org and n.conversation_id = any(v_conversas)
      and public.fn_lgpd_texto_sem_titular(n.body, v_padroes) is distinct from n.body;
    get diagnostics v_n = row_count; v_textos := v_textos + v_n;

    update public.lead_notes n set
      headline = public.fn_lgpd_texto_sem_titular(n.headline, v_padroes),
      body = public.fn_lgpd_texto_sem_titular(n.body, v_padroes),
      embedding = null,  -- derivado do texto antigo
      updated_at = now()
    where n.organization_id = p_org and n.contact_id = v_outro.id
      and (public.fn_lgpd_texto_sem_titular(n.headline, v_padroes) is distinct from n.headline
           or public.fn_lgpd_texto_sem_titular(n.body, v_padroes) is distinct from n.body);
    get diagnostics v_n = row_count; v_textos := v_textos + v_n;

    update public.lead_checkpoints k set
      rolling_summary = public.fn_lgpd_texto_sem_titular(k.rolling_summary, v_padroes),
      commitments = public.fn_lgpd_json_sem_titular(k.commitments, v_padroes),
      objections = public.fn_lgpd_json_sem_titular(k.objections, v_padroes),
      next_action = public.fn_lgpd_texto_sem_titular(k.next_action, v_padroes),
      declaracao = public.fn_lgpd_json_sem_titular(k.declaracao, v_padroes)
    where k.organization_id = p_org and k.contact_id = v_outro.id
      and (public.fn_lgpd_texto_sem_titular(k.rolling_summary, v_padroes) is distinct from k.rolling_summary
           or public.fn_lgpd_json_sem_titular(k.commitments, v_padroes) is distinct from k.commitments
           or public.fn_lgpd_json_sem_titular(k.objections, v_padroes) is distinct from k.objections
           or public.fn_lgpd_texto_sem_titular(k.next_action, v_padroes) is distinct from k.next_action
           or public.fn_lgpd_json_sem_titular(k.declaracao, v_padroes) is distinct from k.declaracao);
    get diagnostics v_n = row_count; v_textos := v_textos + v_n;

    update public.lead_state s set
      next_action = public.fn_lgpd_texto_sem_titular(s.next_action, v_padroes),
      qualification = public.fn_lgpd_json_sem_titular(s.qualification, v_padroes),
      updated_at = now()
    where s.organization_id = p_org and s.contact_id = v_outro.id
      and (public.fn_lgpd_texto_sem_titular(s.next_action, v_padroes) is distinct from s.next_action
           or public.fn_lgpd_json_sem_titular(s.qualification, v_padroes) is distinct from s.qualification);
    get diagnostics v_n = row_count; v_textos := v_textos + v_n;
  end loop;

  if cardinality(v_mensagens) > 0 then
    update public.event_log e set payload = e.payload - 'body_preview'
     where e.organization_id = p_org
       and e.entity_kind = 'message'
       and e.entity_id = any(v_mensagens)
       and e.payload ? 'body_preview';
  end if;

  delete from public.crm_lead_links k
   where k.organization_id = p_org
     and k.target_kind = 'contact'
     and k.target_id = p_contato;
  get diagnostics v_vinculos = row_count;

  return jsonb_build_object('vinculos_com_negocios', v_vinculos, 'textos_de_outras_pessoas', v_textos);
end;
$$;
revoke execute on function public.fn_lgpd_tirar_titular_do_que_e_de_outro(uuid, uuid, text[], text[], text[]) from public, anon, authenticated;
grant execute on function public.fn_lgpd_tirar_titular_do_que_e_de_outro(uuid, uuid, text[], text[], text[]) to service_role;

create or replace function public.fn_lgpd_cascade_redact_contact(p_organization_id uuid, p_contact_id uuid, p_request_id uuid) returns jsonb
    language plpgsql security definer
    set search_path to 'public', 'extensions', 'pg_temp'
    as $$
declare
  v_already bool;
  v_counts jsonb := '{}'::jsonb;
  v_media_paths text[] := '{}';
  v_anon_label text;
  v_count int;
  v_variantes text[] := '{}';
  v_secao record;
  v_secoes jsonb := '{}'::jsonb;
  v_negocios uuid[];
  v_nomes text[];
  v_emails text[];
  v_telefones text[];
  v_unidas uuid[];
  v_unida record;
  v_retorno jsonb;
begin
  perform public.fn_service_lock(p_organization_id,p_contact_id);
  select is_anonymized into v_already
    from contacts
    where id = p_contact_id and organization_id = p_organization_id;

  if not found then
    raise exception 'contact not found' using errcode = 'P0002';
  end if;

  if v_already then
    -- (1294) A principal pode ter sido anonimizada antes de as fichas absorvidas serem.
    -- (1310) O nome, o e-mail e o telefone delas também podem estar no negócio de outra pessoa,
    -- que se acha pelo vínculo da principal: lidos antes de o laço os apagar.
    v_unidas := array(select a from public.fn_lgpd_fichas_absorvidas(p_organization_id, p_contact_id) a);
    if cardinality(v_unidas) > 0 then
      select array_agg(n), array_agg(distinct c.email)
        into v_nomes, v_emails
        from contacts c, unnest(array[c.name, c.display_name, c.address_book_name]) n
       where c.organization_id = p_organization_id
         and c.id = any (v_unidas);
      select coalesce(array_agg(distinct v), '{}')
        into v_telefones
        from (
          select unnest(public.fn_telefone_variantes(c.phone_number)) as v
            from contacts c where c.organization_id = p_organization_id and c.id = any (v_unidas)
          union all
          select unnest(public.fn_telefone_variantes(t.phone_number))
            from contact_phones t where t.organization_id = p_organization_id and t.contact_id = any (v_unidas)
        ) as todos;
      v_counts := public.fn_lgpd_tirar_titular_do_que_e_de_outro(p_organization_id, p_contact_id, v_nomes, v_emails, v_telefones);
    end if;
    for v_unida in
      select a as id from public.fn_lgpd_fichas_absorvidas(p_organization_id, p_contact_id) a
    loop
      v_retorno := public.fn_lgpd_cascade_redact_contact(p_organization_id, v_unida.id, p_request_id);
      v_media_paths := v_media_paths || array(select jsonb_array_elements_text(v_retorno->'media_paths'));
      v_counts := v_counts || jsonb_build_object('fichas_unidas', coalesce((v_counts->>'fichas_unidas')::int, 0) + 1);
    end loop;
    return jsonb_build_object('already_anonymized', true, 'counts', v_counts, 'media_paths', v_media_paths);
  end if;

  -- O rótulo NÃO deriva mais do id (issue #2342): `fn_lgpd_rotulo_anonimizado`
  -- gera um sufixo OPACO (aleatório, gravado no passo 1 abaixo). Antes, o
  -- sufixo eram os 8 primeiros caracteres do uuid do contato — quem tem o
  -- banco casava `Cliente Anonimizado #7a5f0011` com a linha `7a5f0011-…` e
  -- reidentificava o titular pelo próprio rótulo (pseudonimização, não
  -- anonimização: RGPD considerando 26, LGPD art. 12 e art. 13 §4).
  v_anon_label := public.fn_lgpd_rotulo_anonimizado(p_contact_id);

  -- Seções de módulo (D8, 0485): a redação delas é do gatilho
  -- `trg_lgpd_secoes_de_modulo`, que não devolve contagem — mas a contagem é
  -- EVIDÊNCIA (vai para `cascaded_to` no audit e no retorno). Uma chave por
  -- seção declarada, com o nome da tabela, contando pela MESMA `ligacao` do
  -- gatilho ($1 = organização, $2 = contato). Conta ANTES do passo 1 (que
  -- dispara o gatilho): a seção que soltar a própria ligação seguiria contada.
  -- Sem o módulo a tabela não existe e a chave não aparece. Seção com ligação
  -- vazia não é contada: o erro nomeado (`modulo_secao_invalida`) é do gatilho.
  for v_secao in
    select tabela, ligacao from public.modulo_secoes_lgpd order by modulo, tabela
  loop
    if to_regclass(format('public.%I', v_secao.tabela)) is not null
       and btrim(v_secao.ligacao) <> '' then
      execute format('select count(*) from public.%I where (%s)', v_secao.tabela, v_secao.ligacao)
        into v_count using p_organization_id, p_contact_id;
      v_secoes := v_secoes || jsonb_build_object(v_secao.tabela, v_count);
    end if;
  end loop;

  -- (9043) As variantes do principal E dos telefones extras, lidas ANTES de
  -- apagar os extras (passo 1b): o candidato da prospecção casado pelo número
  -- extra também é da pessoa que pediu para ser esquecida.
  select coalesce(array_agg(distinct v), '{}')
    into v_variantes
    from (
      select unnest(public.fn_telefone_variantes(c.phone_number)) as v
        from contacts c
       where c.id = p_contact_id and c.organization_id = p_organization_id
      union all
      select unnest(public.fn_telefone_variantes(t.phone_number))
        from contact_phones t
       where t.contact_id = p_contact_id and t.organization_id = p_organization_id
    ) as todas;

  select coalesce(array_agg(distinct media_storage_path) filter (where media_storage_path is not null), '{}')
    into v_media_paths
    from messages
    where organization_id = p_organization_id
      and conversation_id in (
        select id from conversations
          where contact_id = p_contact_id and organization_id = p_organization_id
      );

  -- (1294) Os negócios DELE e a identificação dele, lidos antes de o passo 1 zerar a
  -- ficha. Negócio de outra pessoa a que ele está só vinculado não entra na lista.
  select coalesce(array_agg(n), '{}') into v_negocios
    from public.fn_lgpd_negocios_do_titular(p_organization_id, p_contact_id) n;
  -- (1310) A ficha absorvida numa fusão, em qualquer nível, é a mesma pessoa: contam o
  -- nome, o e-mail e os telefones dela. A absorvida direta entra mesmo já anonimizada.
  v_unidas := array(
    select p_contact_id
    union select c.id from contacts c where c.organization_id = p_organization_id and c.is_merged_into = p_contact_id
    union select a from public.fn_lgpd_fichas_absorvidas(p_organization_id, p_contact_id) a);
  select array_agg(n), array_agg(distinct c.email)
    into v_nomes, v_emails
    from contacts c, unnest(array[c.name, c.display_name, c.address_book_name]) n
   where c.organization_id = p_organization_id
     and c.id = any (v_unidas);
  -- Separado de `v_variantes`, que os outros passos usam para achar linhas DESTA ficha: as
  -- das absorvidas são achadas quando cada uma passa pela cascata (7y).
  select coalesce(array_agg(distinct v), '{}')
    into v_telefones
    from (
      select unnest(public.fn_telefone_variantes(c.phone_number)) as v
        from contacts c where c.organization_id = p_organization_id and c.id = any (v_unidas)
      union all
      select unnest(public.fn_telefone_variantes(t.phone_number))
        from contact_phones t where t.organization_id = p_organization_id and t.contact_id = any (v_unidas)
    ) as todos;

  -- 1. contacts (irreversible)
  update contacts set
    name = v_anon_label,
    display_name = v_anon_label,
    email = null,
    phone_number = null,
    phone_type = null,
    phone_whatsapp = null,
    cpf_encrypted = null,
    cpf_hash = null,
    birthdate = null,
    is_anonymized = true,
    anonymized_at = now(),
    consent = '{}'::jsonb,
    source_metadata = '{}'::jsonb,
    tags = '{}'::text[],
    updated_at = now()
  where id = p_contact_id and organization_id = p_organization_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('contacts', v_count);

  -- 1b. contact_phones (9043) — os telefones extras, com o `lid` de cada um.
  -- Depois do passo 1: o gatilho de redação das mensagens de grupo, que roda
  -- no `update` acima, ainda precisava lê-los.
  delete from contact_phones
   where organization_id = p_organization_id and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('contact_phones', v_count);

  -- 2. conversations metadata + preview strip
  update conversations set
    metadata = '{}'::jsonb,
    last_message_preview = null,
    last_handoff_reason = null,
    updated_at = now()
  where contact_id = p_contact_id and organization_id = p_organization_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('conversations', v_count);

  -- 3. messages: redact body + null media + strip metadata (preserve status/timestamps/conversation_id)
  update messages set
    body = '[mensagem anonimizada]',
    media_url = null,
    media_mime = null,
    media_size_bytes = null,
    media_storage_path = null,
    media_derived_text = null,
    -- `external_id` guarda o TELEFONE do titular (número no inbound, id do
    -- provider no outbound) e sobrevivia legível na linha que RESTA da
    -- anonimização — a última PII viva do pedido de exclusão. Zerar não quebra
    -- nada que dependa da coluna: o unique (organization_id, external_id)
    -- trata NULL como distinto de todo NULL, a citação (`reply_to_message_id`)
    -- aponta para o id da linha e não para o `external_id`, e o eco do provider
    -- só deduplica mensagem ainda em voo — pedido de exclusão não manda nada.
    external_id = null,
    metadata = '{}'::jsonb,
    updated_at = now()
  where organization_id = p_organization_id
    and conversation_id in (
      select id from conversations
        where contact_id = p_contact_id and organization_id = p_organization_id
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('messages', v_count);

  -- 4. crm_lead_activities — strip payload, metadata E reason (migration 0071).
  update crm_lead_activities set
    payload = '{}'::jsonb,
    metadata = '{}'::jsonb,
    reason = null
  where organization_id = p_organization_id
    and (
      contact_id = p_contact_id
      or lead_id = any (v_negocios)
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('activities', v_count);

  -- 5. crm_leads — strip title/description/custom_fields/source_metadata/tags but PRESERVE pipeline/stage/value
  update crm_leads set
    title = v_anon_label,
    description = null,
    custom_fields = '{}'::jsonb,
    source_metadata = '{}'::jsonb,
    tags = '{}'::text[],
    updated_at = now()
  where organization_id = p_organization_id
    and id = any (v_negocios);
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('leads', v_count);
  -- 5b. lead_field_proposals (0772, #3316) — a proposta de campo que a IA leu
  -- num DOCUMENTO (voucher, bilhete, apólice). `trecho` é o texto do documento
  -- sobre a PESSOA e os dois valores são o dado que a IA extraiu: o MESMO
  -- tratamento do `custom_fields` do próprio negócio (passo 5) — campo, status
  -- e decisão PERMANECEM (a fila continua explicável), o conteúdo identificável
  -- sai. Alcança os negócios do titular (`v_negocios`), como os passos 4 e 5.
  -- Gate: tests/invariants/cascata-lgpd-nao-encolhe.test.ts (catraca da lista).
  update lead_field_proposals set
    trecho = v_anon_label,
    valor_proposto = null,
    valor_anterior = null,
    motivo_recusa = null,
    updated_at = now()
  where organization_id = p_organization_id
    and lead_id = any (v_negocios)
    -- Redação IDEMPOTENTE: a segunda anonimização não deve contar linha de novo
    -- (o `already_anonymized` já barra, mas a condição também protege o rerun
    -- parcial que a 0414 permite).
    and (trecho is distinct from v_anon_label
         or valor_proposto is not null
         or valor_anterior is not null
         or motivo_recusa is not null);
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('lead_field_proposals', v_count);

  -- 5c. (1294) O que é de OUTRA pessoa: sai o vínculo e o que identifica o titular; o
  -- negócio, a conversa, as notas e os resumos dela ficam.
  v_counts := v_counts || public.fn_lgpd_tirar_titular_do_que_e_de_outro(
    p_organization_id, p_contact_id, v_nomes, v_emails, v_telefones);

  -- 6. orders — PRESERVE values + status + timestamps. Strip personal fields from payload jsonb
  --    and replace customer_external_id with null (FK-safe; soft de-link). Keep contact_id null.
  update orders set
    payload = (coalesce(payload, '{}'::jsonb))
      - 'customer'
      - 'customer_name'
      - 'customer_email'
      - 'customer_phone'
      - 'shipping_address'
      - 'billing_address'
      - 'contact_identification',
    customer_external_id = null,
    contact_id = null,
    is_anonymized = true,
    updated_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('orders', v_count);

  -- 6b. crm_proposals (migration 0477, #1504) — PRESERVA número, valores,
  -- itens, datas e status; redige só o que identifica a PESSOA. Ver o
  -- cabeçalho desta migration para o porquê de cada coluna.
  -- O PDF que o cliente recebeu (bucket `propostas`, `<org>/<proposta>.pdf`)
  -- tem o nome dele impresso: redigir as colunas e deixar o arquivo seria
  -- anonimizar a linha e manter o documento. Vai para a mesma fila de expurgo
  -- da mídia (passo 7), com o bucket CERTO — a mensagem que levou o PDF
  -- aponta para o mesmo caminho, mas o passo 7 só enfileira `whatsapp-media`.
  -- Lido ANTES de o passo seguinte zerar `pdf_path`.
  insert into storage_redaction_queue (organization_id, request_id, bucket, object_path)
  select p_organization_id, p_request_id, 'propostas', pdf_path
    from crm_proposals
   where organization_id = p_organization_id
     and contact_id = p_contact_id
     and pdf_path is not null and length(pdf_path) > 0
     -- só arquivo DESTA organização: o expurgo nunca alcança o PDF de outra
     and pdf_path like p_organization_id::text || '/%'
  on conflict (bucket, object_path) do nothing;
  update crm_proposals set
    destinatario_nome = v_anon_label,
    briefing_json = '{}'::jsonb,
    resumo_comercial = null,
    -- o texto do documento como foi montado e como foi editado à mão: é o
    -- conteúdo do PDF, com o mesmo nome dentro.
    rendered_snapshot = null,
    secoes_editadas = null,
    pdf_path = null,
    updated_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('crm_proposals', v_count);

  -- CAMPANHAS: o que foi DITO à pessoa e o endereço para onde foi.
  update campaign_recipients set
    rendered_body = null,
    recipient_address = null,
    variables = '{}'::jsonb,
    last_error_detail = null,
    updated_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('campaign_recipients', v_count);

  -- LISTA DE EXCLUSÃO: solta o vínculo e apaga a cauda do telefone.
  update campaign_suppressions set
    address_tail = null,
    reason = null,
    contact_id = null
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('campaign_suppressions', v_count);

  -- 6c. sales — a comanda SAIU desta cascata (PR #1907, item 1).
  -- Este passo alterava a comanda pelo NOME, e as cinco tabelas da comanda
  -- saíram do baseline para nascerem só na instalação do módulo (ADR-0002
  -- D2/D3): sem o módulo a tabela não existe e a alteração abortava a
  -- ANONIMIZAÇÃO INTEIRA com `relation "sales" does not exist` — 68
  -- ocorrências no CI do #1907 — além de violar a D8 (migration 0485), que
  -- proíbe o núcleo nomear tabela de módulo. A redação da comanda acontece
  -- agora pela SEÇÃO declarada `financeiro/sales` em `modulo_secoes_lgpd`,
  -- que `trg_lgpd_secoes_de_modulo` aplica nos DOIS caminhos de anonimização
  -- (a cascata e a virada `is_anonymized` de `fn_lgpd_anonymize_contact`) —
  -- e pula, sem erro, onde o módulo não está instalado (`to_regclass`), que é
  -- exatamente o contrato.
  -- 6d. conversation_notes (migration 0483, F3 da #1863) — a nota interna é
  -- texto escrito SOBRE a pessoa durante o atendimento, e o anexo dela é mídia
  -- ancorada na conversa: os dois entram no alcance do titular. A 0477 já
  -- mostrou o desenho (arquivo vai para a fila ANTES de a coluna ser zerada).
  -- O bucket é `internal-media`, e não o do passo 7: a nota nunca sobe no
  -- `whatsapp-media` (é o bucket do canal do CLIENTE), e enfileirar o caminho
  -- num bucket onde ele não está deixaria a remoção apontando para o nada —
  -- a mesma falha de não ter anonimizado, um endereço mais para a direita.
  -- Por isso os caminhos de nota também NÃO entram em `v_media_paths`: essa
  -- lista só existe para o passo 7, que enfileira `whatsapp-media`.
  insert into storage_redaction_queue (organization_id, request_id, bucket, object_path)
  select p_organization_id, p_request_id, 'internal-media', n.media_storage_path
    from conversation_notes n
   where n.organization_id = p_organization_id
     and n.conversation_id in (
       select id from conversations
        where contact_id = p_contact_id and organization_id = p_organization_id
     )
     and n.media_storage_path is not null and length(n.media_storage_path) > 0
     and n.media_storage_path like p_organization_id::text || '/%'
  on conflict (bucket, object_path) do nothing;
  update conversation_notes set
    body = '[nota interna anonimizada]',
    media_storage_path = null,
    media_mime = null,
    media_size_bytes = null
  where organization_id = p_organization_id
    and conversation_id in (
      select id from conversations
       where contact_id = p_contact_id and organization_id = p_organization_id
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('conversation_notes', v_count);

  -- 7. enqueue media for async deletion (idempotent via unique (bucket, object_path))
  if array_length(v_media_paths, 1) > 0 then
    insert into storage_redaction_queue (organization_id, request_id, bucket, object_path)
    select p_organization_id, p_request_id, 'whatsapp-media', path
      from unnest(v_media_paths) as path
      where path is not null and length(path) > 0
    on conflict (bucket, object_path) do nothing;
  end if;

  -- 7b. voice_calls — o TELEFONE de quem falou ao telefone (migration 0235).
  --     A `transcript` guarda em texto o que a pessoa FALOU (nome, endereço): sai
  --     junto (1294).
  update voice_calls set
    transcript = null,
    peer_phone = v_anon_label,
    owner_user_id = null,
    created_by = null,
    updated_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('voice_calls', v_count);

  update prospecting_candidates set suppression_salt = gen_random_bytes(32)
  where organization_id = p_organization_id
    and (contact_id = p_contact_id
         or (phone is not null
             and regexp_replace(phone, '\D', '', 'g') = any (v_variantes)))
    and suppression_salt is null;
  update prospecting_candidates set
    suppression_place = hmac(convert_to(place_id, 'UTF8'), suppression_salt, 'sha256'),
    suppression_phone = case when phone is null then null
      else hmac(convert_to(phone, 'UTF8'), suppression_salt, 'sha256') end,
    place_id = 'redacted:' || id::text,
    phone = null,
    data = jsonb_build_object('key', 'redacted:' || id::text,
      'name', v_anon_label, 'phone', null, 'website', null,
      'category', null, 'address', null, 'maps_url', null,
      'rating', null, 'reviews', null, 'emails', '[]'::jsonb, 'socials', '[]'::jsonb),
    status = 'skipped', service_boundary = null, error = null, updated_at = now()
  where organization_id = p_organization_id
    and (contact_id = p_contact_id
         or (phone is not null
             and regexp_replace(phone, '\D', '', 'g') = any (v_variantes)));
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('prospecting_candidates', v_count);

  -- agent_cases — o que a IA escreveu SOBRE a pessoa quando travou (migration 0280).
  update agent_cases set
    title = v_anon_label,
    summary = '[resumo anonimizado]',
    blocker = '[bloqueio anonimizado]',
    context_snapshot = '{}'::jsonb
  where organization_id = p_organization_id
    and conversation_id in (
      select id from conversations
        where contact_id = p_contact_id and organization_id = p_organization_id
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('agent_cases', v_count);

  -- agent_case_events — a linha do tempo do caso (migration 0280).
  update agent_case_events set
    body = null,
    metadata = '{}'::jsonb
  where organization_id = p_organization_id
    and case_id in (
      select id from agent_cases
        where organization_id = p_organization_id
          and conversation_id in (
            select id from conversations
              where contact_id = p_contact_id and organization_id = p_organization_id
          )
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('agent_case_events', v_count);

  -- demandas — o assunto do pedido (migration 0280).
  update demandas set
    assunto = null
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('demandas', v_count);

  -- agent_inbox_items — o aviso que leva o texto do caso para a Central (migration 0280/0292).
  update agent_inbox_items set
    status = 'resolved',
    resolved_at = now(),
    body = 'Contato anonimizado.',
    ref_id = null
  where organization_id = p_organization_id
    and kind in ('handoff', 'case_stale', 'aviso_de_caso_nao_entregue')
    and (
      (ref_kind = 'contact' and ref_id = p_contact_id)
      or (ref_kind = 'conversation' and ref_id in (
            select id from conversations
              where contact_id = p_contact_id and organization_id = p_organization_id
          ))
      or (ref_kind = 'agent_case' and ref_id in (
            select id from agent_cases
              where organization_id = p_organization_id
                and conversation_id in (
                  select id from conversations
                    where contact_id = p_contact_id and organization_id = p_organization_id
                )
          ))
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('agent_inbox_items', v_count);

  -- agent_case_chat_messages — a consulta interna da equipe à IA SOBRE o caso (migration 0281).
  update agent_case_chat_messages set
    body = null,
    redacted_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id
    and redacted_at is null;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('agent_case_chat_messages', v_count);

  -- passagens_de_atendimento — o BRIEFING é sobre a pessoa (migration 0291).
  update passagens_de_atendimento set
    body       = v_anon_label,
    title      = null,
    notes      = null,
    content    = null,
    tentativas = '[]'::jsonb
  where organization_id = p_organization_id and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('passagens_de_atendimento', v_count);

  -- entregas_de_aviso_de_caso — o registro do aviso ao suporte (migration 0292).
  update entregas_de_aviso_de_caso set
    erro_detalhe = null
  where organization_id = p_organization_id
    and case_id in (
      select id from agent_cases
        where organization_id = p_organization_id
          and conversation_id in (
            select id from conversations
              where contact_id = p_contact_id and organization_id = p_organization_id
          )
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('entregas_de_aviso_de_caso', v_count);

  -- channel_session_groups.subject — o NOME do grupo, e a FK contact_id aponta
  -- para o placeholder do grupo (contacts.kind = 'whatsapp_group'), nunca para
  -- o titular real sendo anonimizado neste caminho — mas a FK para contacts e o
  -- nome da coluna casam o padrão automático do escopo (migration 0482), e
  -- nulificar não perde nada operacional: número, conversa e liga/desliga ficam.
  update public.channel_session_groups set
    subject = null
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('channel_session_groups', v_count);

  -- 6z. scheduled_messages (migration 1017): a mensagem agendada no chat é o
  --     TEXTO que a empresa ia mandar à pessoa, e `template` guarda os valores
  --     do modelo aprovado. As duas saem de TODA agendada do contato (pelo
  --     contato ou pela conversa dele: `contact_id` é `on delete set null`). A
  --     que ainda não saiu (`agendada`) vira `cancelada`: anonimizado não recebe
  --     mensagem. A LINHA fica (status, horário, quem agendou, `message_id`):
  --     é a trilha do que a equipe fez, sem o conteúdo.
  update public.scheduled_messages set
    body = '[mensagem anonimizada]',
    template = null,
    status = case when status = 'agendada' then 'cancelada' else status end,
    motivo = case when status = 'agendada'
                  then 'Cancelada: o contato foi anonimizado (LGPD).' else motivo end,
    concluida_em = case when status = 'agendada' then now() else concluida_em end,
    updated_at = now()
  where organization_id = p_organization_id
    and (contact_id = p_contact_id
         or conversation_id in (
           select id from conversations
            where contact_id = p_contact_id and organization_id = p_organization_id
         ));
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('scheduled_messages', v_count);

  -- 6y. contact_enrichments (migration 1150): o enriquecimento da EMPRESA do
  --     contato (dado público de pessoa jurídica, colhido no site ou na pesquisa
  --     de empresas). A linha sai inteira: sem o contato identificável, o vínculo
  --     entre a pessoa e a empresa onde ela trabalha é o que ainda a identifica.
  delete from public.contact_enrichments
   where organization_id = p_organization_id
     and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('contact_enrichments', v_count);

  -- 7z. as contagens das seções de módulo (calculadas antes do passo 1); o
  --     núcleo vence numa colisão de nome.
  v_counts := v_secoes || v_counts;

  -- 7y. (1294) As fichas que uma fusão absorveu nesta guardam nome, telefone e e-mail da
  -- mesma pessoa: passam pela mesma cascata.
  v_count := 0;
  for v_unida in
    select a as id from public.fn_lgpd_fichas_absorvidas(p_organization_id, p_contact_id) a
  loop
    v_retorno := public.fn_lgpd_cascade_redact_contact(p_organization_id, v_unida.id, p_request_id);
    v_media_paths := v_media_paths || array(select jsonb_array_elements_text(v_retorno->'media_paths'));
    v_count := v_count + 1;
  end loop;
  v_counts := v_counts || jsonb_build_object('fichas_unidas', v_count);

  -- 8. dense audit row
  insert into api_audit_log (organization_id, action, actor_user_id, resource_type, resource_id, metadata, bypassed_rls)
  values (
    p_organization_id,
    'lgpd.redact_executed',
    null,
    'contact',
    p_contact_id,
    jsonb_build_object(
      'cascaded_to', v_counts,
      'media_queued', coalesce(array_length(v_media_paths, 1), 0),
      'request_id', p_request_id
    ),
    true
  );

  return jsonb_build_object(
    'already_anonymized', false,
    'counts', v_counts,
    'media_paths', v_media_paths
  );
end;
$$;
revoke execute on function public.fn_lgpd_cascade_redact_contact(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_lgpd_cascade_redact_contact(uuid, uuid, uuid) to service_role;

create or replace function public.fn_lgpd_anonymize_contact(p_organization_id uuid,p_contact_id uuid)
returns jsonb language plpgsql security definer set search_path=public, pg_temp as $$
declare c public.contacts; support jsonb; v_quando timestamptz; v_unidas int;
begin
 support:=public.fn_support_context();
 if auth.uid() is null or not public.fn_support_write_allowed(p_organization_id)
  or not (public.fn_role_at_least(p_organization_id,'admin') or (support is null and exists(
   select 1 from public.platform_admins pa where pa.user_id=auth.uid() and pa.revoked_at is null and pa.scope='full'))) then
  raise exception 'contact_anonymize_forbidden' using errcode='42501';
 end if;
 if not public.fn_session_mfa_proven() then raise exception 'contact_anonymize_mfa_required' using errcode='42501';end if;
 if not public.fn_role_at_least(p_organization_id,'admin')
  and coalesce(auth.jwt()->>'aal','aal1')<>'aal2'
  and exists(select 1 from auth.mfa_factors where user_id=auth.uid() and factor_type='totp' and status='verified') then
  raise exception 'contact_anonymize_mfa_required' using errcode='42501';
 end if;
 perform public.fn_service_lock(p_organization_id,p_contact_id);
 select * into c from public.contacts where organization_id=p_organization_id and id=p_contact_id for update;
 if not found then raise exception 'contact_not_found' using errcode='P0002';end if;
 if c.is_anonymized then
  -- (1310) A ficha que uma fusão absorveu nesta pode ter ficado com os dados. A cascata só
  -- alcança as absorvidas quando a principal já foi anonimizada, e a data original fica.
  v_unidas:=coalesce((public.fn_lgpd_cascade_redact_contact(p_organization_id,p_contact_id,null)->'counts'->>'fichas_unidas')::int,0);
  return jsonb_build_object('already_anonymized',true,'anonymized_at',c.anonymized_at,'fichas_unidas',v_unidas);
 end if;
 -- issue #1504 — a redação em si é da função ÚNICA. Este caminho (o botão) e o
 -- pedido formal passam por aqui; o portão acima é quem decide QUEM pode
 -- anonimizar, e nada é escrito por conta próprio neste corpo.
 v_unidas:=coalesce((public.fn_lgpd_cascade_redact_contact(p_organization_id,p_contact_id,null)->'counts'->>'fichas_unidas')::int,0);
 select anonymized_at into v_quando
   from public.contacts where organization_id=p_organization_id and id=p_contact_id;
 return jsonb_build_object('already_anonymized',false,'anonymized_at',v_quando,'fichas_unidas',v_unidas);
end;$$;
revoke all on function public.fn_lgpd_anonymize_contact(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.fn_lgpd_anonymize_contact(uuid, uuid) to authenticated;

-- `create or replace` apaga o prazo gravado na função (1294): reposto nas duas.
alter function public.fn_lgpd_cascade_redact_contact(uuid, uuid, uuid) set statement_timeout = '120s';
alter function public.fn_lgpd_anonymize_contact(uuid, uuid) set statement_timeout = '120s';

-- (1310) A chave `is_merged_into` é `on delete set null`: excluir a ficha principal soltava as
-- que ela reúne, com os dados da pessoa e fora do alcance de quem anonimizasse. A exclusão pedida
-- por uma sessão é recusada, inclusive dentro das funções `security definer` (por isso a pergunta é
-- `auth.uid()`, e não `current_user`). Passam a chave de serviço e a exclusão da empresa inteira,
-- que leva as unidas junto (molde da 1019). Unida já anonimizada não barra: não há dado a soltar.
create or replace function public.fn_contato_com_fichas_unidas_nao_sai()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null
     or not exists (select 1 from public.organizations o where o.id = old.organization_id) then
    return old;
  end if;
  if exists (
    select 1 from public.contacts c
     where c.organization_id = old.organization_id and c.is_merged_into = old.id and not c.is_anonymized
  ) then
    raise exception using
      errcode = 'HB409',
      message = 'contato_com_fichas_unidas',
      detail  = 'O contato reúne outras fichas da mesma pessoa. Para apagar os dados, anonimize o contato.';
  end if;
  return old;
end;
$$;
revoke execute on function public.fn_contato_com_fichas_unidas_nao_sai() from public, anon, authenticated;

drop trigger if exists trg_contato_com_fichas_unidas_nao_sai on public.contacts;
create trigger trg_contato_com_fichas_unidas_nao_sai
  before delete on public.contacts
  for each row execute function public.fn_contato_com_fichas_unidas_nao_sai();

-- O corpo é o da 1269, com o que está marcado (1310).
create or replace function public.fn_excluir_contatos_em_lote(
  p_organization_id uuid,
  p_contact_ids uuid[]
)
returns uuid[]
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_alvo uuid[];
  v_apagados uuid[];
begin
  if auth.uid() is not null then
    if p_organization_id is null
       or p_organization_id not in (select public.fn_user_org_ids())
       or not public.fn_role_at_least(p_organization_id, 'manager') then
      raise exception using errcode = '42501', message = 'insufficient_role';
    end if;
    if not public.fn_session_mfa_proven() then
      return '{}'::uuid[];
    end if;
    if not public.fn_support_write_allowed(p_organization_id) then
      raise exception using errcode = '42501', message = 'support_readonly';
    end if;
  end if;

  if p_organization_id is null or p_contact_ids is null or cardinality(p_contact_ids) = 0 then
    return '{}'::uuid[];
  end if;
  if cardinality(p_contact_ids) > 100 then
    raise exception using errcode = '22023', message = 'lote_grande_demais';
  end if;

  select coalesce(array_agg(c.id), '{}'::uuid[]) into v_alvo
    from public.contacts c
   where c.organization_id = p_organization_id
     and c.id = any (p_contact_ids)
     and c.is_merged_into is null
     and c.is_anonymized = false
     and not exists (
       select 1 from public.calendar_appointments a
        where a.contact_id = c.id and a.organization_id = p_organization_id
     )
     -- 1019: negócio em aberto barra a ficha (o gatilho recusaria e abortaria o bloco inteiro).
     and not exists (
       select 1 from public.crm_leads l
        where l.contact_id = c.id and l.organization_id = p_organization_id and l.status = 'open'
     )
     -- (1310) A ficha que reúne outras: o gatilho a recusaria e derrubaria o lote inteiro.
     and not exists (
       select 1 from public.contacts u
        where u.is_merged_into = c.id and u.organization_id = p_organization_id and not u.is_anonymized
     );
  if cardinality(v_alvo) = 0 then
    return '{}'::uuid[];
  end if;

  -- O que a RLS dava: conversa fora do alcance de quem pede não sai por ele.
  if auth.uid() is not null and exists (
    select 1 from public.conversations c
     where c.organization_id = p_organization_id and c.contact_id = any (v_alvo)
       and not public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id)
  ) then
    raise exception using errcode = '42501', message = 'conversa_fora_do_alcance';
  end if;
  -- E pela conversa de cada mensagem que vai sair (pode ser conversa de outro contato).
  if auth.uid() is not null and exists (
    select 1 from public.messages m
      join public.conversations c on c.id = m.conversation_id
     where m.contact_id = any (v_alvo) and m.organization_id = p_organization_id
       and not public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id)
  ) then
    raise exception using errcode = '42501', message = 'conversa_fora_do_alcance';
  end if;

  delete from public.messages
   where organization_id = p_organization_id and contact_id = any (v_alvo);
  delete from public.conversations
   where organization_id = p_organization_id and contact_id = any (v_alvo);

  with d as (
    delete from public.contacts
     where organization_id = p_organization_id and id = any (v_alvo)
    returning id
  )
  select coalesce(array_agg(id), '{}'::uuid[]) into v_apagados from d;

  if cardinality(v_apagados) <> cardinality(v_alvo) then
    raise exception using errcode = 'P0001', message = 'lote_nao_apagou_tudo';
  end if;

  return v_apagados;
end;
$$;
revoke execute on function public.fn_excluir_contatos_em_lote(uuid, uuid[]) from public, anon;
grant execute on function public.fn_excluir_contatos_em_lote(uuid, uuid[]) to authenticated, service_role;

notify pgrst, 'reload schema';
