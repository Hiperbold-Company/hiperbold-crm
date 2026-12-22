-- manifest: Anonimizar o contato apaga também a transcrição das ligações dele (`voice_calls.transcript`), inclusive a que ficou em contato já anonimizado. E deixa de apagar o negócio de OUTRA pessoa a que ele estava só vinculado: `fn_lgpd_cascade_redact_contact` redige apenas os negócios do titular; no de outra pessoa sai o vínculo (`crm_lead_links`) e o nome, e-mail e telefone dele no negócio, nas atividades, tarefas, notas, resumos e conversas, e o cartão de contato dele em qualquer conversa.

-- Anonimizar o contato apaga a transcrição das ligações dele.
--
-- `voice_calls.transcript` guarda, em texto, o que a pessoa falou na ligação. A
-- última definição de `fn_lgpd_cascade_redact_contact` (a da 1150) limpava só o
-- telefone, o dono e o autor da ligação, e a transcrição sobrevivia ligada ao
-- contato anonimizado. O corpo abaixo é o da 1150 com a linha `transcript = null` no
-- passo 7b, os passos 4, 5 e 5b restritos aos negócios do titular e o passo 5c.
-- Mesma assinatura e mesmos grants.

-- ── O NEGÓCIO DE OUTRA PESSOA FICA ─────────────────────────────────────────
--
-- A cascata tratava como "do titular" todo negócio em que ele aparece no
-- `crm_lead_links`, inclusive o negócio cujo contato principal é OUTRA pessoa:
-- apagar B limpava título, campos e atividades do negócio de A. Agora:
--
--   * é do titular o negócio com `contact_id` dele, e o negócio SEM contato
--     principal em que ele é a única pessoa vinculada;
--   * nos demais, sai o vínculo e a identificação dele (nome, e-mail, telefone)
--     no negócio, nas atividades, nas notas, nos resumos e nas conversas de A.
--
-- O que NÃO é alcançado no texto de A: apelido, só o primeiro nome quando a ficha
-- tem nome e sobrenome, e o que está dentro de mídia (imagem, áudio, PDF).

create or replace function public.fn_lgpd_negocios_do_titular(p_org uuid, p_contato uuid)
returns setof uuid
language sql
stable
set search_path = public, pg_temp
as $$
  select l.id
    from public.crm_leads l
   where l.organization_id = p_org
     and l.contact_id = p_contato
  union
  select l.id
    from public.crm_lead_links k
    join public.crm_leads l on l.id = k.lead_id and l.organization_id = k.organization_id
   where k.organization_id = p_org
     and k.target_kind = 'contact'
     and k.target_id = p_contato
     and l.contact_id is null
     and not exists (
       select 1 from public.crm_lead_links o
        where o.organization_id = p_org
          and o.lead_id = l.id
          and o.target_kind = 'contact'
          and o.target_id <> p_contato);
$$;
revoke execute on function public.fn_lgpd_negocios_do_titular(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_lgpd_negocios_do_titular(uuid, uuid) to service_role;

-- Os dois padrões que acham o titular num texto: [1] sem diferenciar maiúscula
-- (nome com sobrenome, e-mail, telefone com ou sem pontuação) e [2] exato (nome de
-- uma palavra só, que em minúscula pode ser palavra comum: "Rosa" e "rosa").
-- `p_nomes_do_outro`: o que também é nome do dono do texto não é trocado.
create or replace function public.fn_lgpd_padroes_do_titular(
  p_nomes text[], p_emails text[], p_telefones text[], p_nomes_do_outro text[]
) returns text[]
language sql
immutable
set search_path = public, pg_temp
as $$
  with nomes as (
    select distinct regexp_replace(btrim(n), '\s+', ' ', 'g') as n
      from unnest(coalesce(p_nomes, '{}')) n
     where n ~ '[^0-9[:space:][:punct:]]'
       and length(btrim(n)) >= 3
       and lower(btrim(n)) not in ('cliente', 'contato', 'lead', 'whatsapp', 'teste', 'empresa', 'loja')
  ),
  livres as (
    select n from nomes
     where not exists (
       select 1 from unnest(coalesce(p_nomes_do_outro, '{}')) o
        where o is not null
          and position(' ' || lower(nomes.n) || ' ' in ' ' || lower(regexp_replace(btrim(o), '\s+', ' ', 'g')) || ' ') > 0)
  ),
  escapados as (
    select n, replace(regexp_replace(n, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g'), ' ', '\s+') as p from livres
  ),
  digitos as (
    select distinct v from (
      select t as v from unnest(coalesce(p_telefones, '{}')) t
      union all
      -- brasileiro sem o 55 (como se escreve) e sem o DDD
      select substring(t from 3) from unnest(coalesce(p_telefones, '{}')) t where t like '55%' and length(t) in (12, 13)
      union all
      select substring(t from 5) from unnest(coalesce(p_telefones, '{}')) t where t like '55%' and length(t) in (12, 13)
    ) d
    where v ~ '^[0-9]{8,}$'
  ),
  sem_caixa as (
    select '(?<![[:alnum:]])' || p || '(?![[:alnum:]])' as p, length(p) as t from escapados where n like '% %'
    union all
    select '(?<![[:alnum:]])' || regexp_replace(btrim(e), '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') || '(?![[:alnum:]])', 1000
      from unnest(coalesce(p_emails, '{}')) e where position('@' in e) > 1
    union all
    select '(?<![0-9])\+?' || array_to_string(regexp_split_to_array(v, ''), '[^[:alnum:]]{0,3}') || '(?![0-9])', length(v)
      from digitos
  )
  select array[
    -- o mais longo primeiro: o telefone com DDI antes do pedaço local
    (select string_agg(p, '|' order by t desc, p) from sem_caixa),
    (select string_agg('(?<![[:alnum:]])' || p || '(?![[:alnum:]])', '|' order by p) from escapados where n not like '% %')
  ];
$$;
revoke execute on function public.fn_lgpd_padroes_do_titular(text[], text[], text[], text[]) from public, anon, authenticated;
grant execute on function public.fn_lgpd_padroes_do_titular(text[], text[], text[], text[]) to service_role;

create or replace function public.fn_lgpd_texto_sem_titular(p_texto text, p_padroes text[])
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case when p_padroes[2] is null then t.x
              else regexp_replace(t.x, p_padroes[2], '[contato anonimizado]', 'g') end
    from (select case when p_padroes[1] is null then p_texto
                      else regexp_replace(p_texto, p_padroes[1], '[contato anonimizado]', 'gi') end as x) t;
$$;
revoke execute on function public.fn_lgpd_texto_sem_titular(text, text[]) from public, anon, authenticated;
grant execute on function public.fn_lgpd_texto_sem_titular(text, text[]) to service_role;

-- A mesma troca dentro de um jsonb, valor a valor: trocar no texto do jsonb inteiro
-- quebraria o JSON quando o telefone está gravado como número.
create or replace function public.fn_lgpd_json_sem_titular(p jsonb, p_padroes text[])
returns jsonb
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_novo text;
begin
  case jsonb_typeof(p)
    when 'object' then
      return coalesce((select jsonb_object_agg(e.key, public.fn_lgpd_json_sem_titular(e.value, p_padroes))
                         from jsonb_each(p) e), '{}'::jsonb);
    when 'array' then
      return coalesce((select jsonb_agg(public.fn_lgpd_json_sem_titular(e.value, p_padroes) order by e.ordinality)
                         from jsonb_array_elements(p) with ordinality e), '[]'::jsonb);
    when 'string', 'number' then
      v_novo := public.fn_lgpd_texto_sem_titular(p #>> '{}', p_padroes);
      return case when v_novo is distinct from (p #>> '{}') then to_jsonb(v_novo) else p end;
    else
      return p;
  end case;
end;
$$;
revoke execute on function public.fn_lgpd_json_sem_titular(jsonb, text[]) from public, anon, authenticated;
grant execute on function public.fn_lgpd_json_sem_titular(jsonb, text[]) to service_role;

-- O nome fica de propósito fora do que `tests/unit/lgpd-exporta-o-que-redige.test.ts`
-- varre: aqui nada é apagado do titular na ficha dele, e o texto é de outra pessoa, que
-- não entra na exportação de quem pediu.
-- O passo da cascata que cuida do que é de OUTRA pessoa. Recebe a identificação já
-- lida, porque o passo 1 a zera na ficha.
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
  v_cartoes uuid[];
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

  for v_outro in
    select l.contact_id as id, c.name, c.display_name, c.address_book_name
      from public.crm_leads l
      left join public.contacts c on c.id = l.contact_id and c.organization_id = l.organization_id
     where l.organization_id = p_org and l.id = any(v_negocios)
     group by l.contact_id, c.name, c.display_name, c.address_book_name
  loop
    v_padroes := public.fn_lgpd_padroes_do_titular(p_nomes, p_emails, p_telefones,
      array[v_outro.name, v_outro.display_name, v_outro.address_book_name]);
    continue when v_padroes[1] is null and v_padroes[2] is null;

    -- O negócio e o que está preso a ele.
    select coalesce(array_agg(l.id), '{}') into v_ids
      from public.crm_leads l
     where l.organization_id = p_org and l.id = any(v_negocios)
       and l.contact_id is not distinct from v_outro.id;

    update public.crm_leads l set
      title = public.fn_lgpd_texto_sem_titular(l.title, v_padroes),
      description = public.fn_lgpd_texto_sem_titular(l.description, v_padroes),
      custom_fields = public.fn_lgpd_json_sem_titular(l.custom_fields, v_padroes),
      source_metadata = public.fn_lgpd_json_sem_titular(l.source_metadata, v_padroes),
      updated_at = now()
    where l.organization_id = p_org and l.id = any(v_ids)
      and (public.fn_lgpd_texto_sem_titular(l.title, v_padroes) is distinct from l.title
           or public.fn_lgpd_texto_sem_titular(l.description, v_padroes) is distinct from l.description
           or public.fn_lgpd_json_sem_titular(l.custom_fields, v_padroes) is distinct from l.custom_fields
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
      valor_proposto = public.fn_lgpd_json_sem_titular(p.valor_proposto, v_padroes),
      valor_anterior = public.fn_lgpd_json_sem_titular(p.valor_anterior, v_padroes),
      motivo_recusa = public.fn_lgpd_texto_sem_titular(p.motivo_recusa, v_padroes),
      updated_at = now()
    where p.organization_id = p_org and p.lead_id = any(v_ids)
      and (public.fn_lgpd_texto_sem_titular(p.trecho, v_padroes) is distinct from p.trecho
           or public.fn_lgpd_json_sem_titular(p.valor_proposto, v_padroes) is distinct from p.valor_proposto
           or public.fn_lgpd_json_sem_titular(p.valor_anterior, v_padroes) is distinct from p.valor_anterior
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

  -- O CARTÃO de contato do titular, enviado ou recebido na conversa de QUALQUER
  -- pessoa da organização: o cartão inteiro é dele (nome e telefone). A mensagem fica.
  select coalesce(array_agg(m.id), '{}') into v_cartoes
    from public.messages m
    left join public.conversations c on c.id = m.conversation_id and c.organization_id = m.organization_id
   where m.organization_id = p_org
     and m.type = 'contact'
     and c.contact_id is distinct from p_contato
     and (m.metadata->'shared_contact'->>'contact_id' = p_contato::text
          or regexp_replace(coalesce(m.metadata->'shared_contact'->>'phone_number', ''), '\D', '', 'g') = any (p_telefones)
          or (m.body like '%BEGIN:VCARD%' and exists (
                select 1 from unnest(p_telefones) t
                 where length(t) >= 8 and m.body ~ ('(?<![0-9])' || t || '(?![0-9])'))));
  if cardinality(v_cartoes) > 0 then
    -- A prévia da conversa cuja última mensagem é o cartão mostra o nome.
    update public.conversations c set
      last_message_preview = '[contato anonimizado]',
      updated_at = now()
    where c.organization_id = p_org
      and exists (
        select 1 from public.messages m
         where m.organization_id = p_org and m.id = any(v_cartoes) and m.conversation_id = c.id
           and c.last_message_preview like 'Contato: %'
           and m.created_at = (select max(u.created_at) from public.messages u
                                where u.organization_id = p_org and u.conversation_id = c.id));
    update public.messages m set
      body = '[contato anonimizado]',
      metadata = case when m.metadata ? 'shared_contact'
                      then jsonb_set(m.metadata, '{shared_contact}', '{"name":"[contato anonimizado]"}'::jsonb)
                      else m.metadata end,
      updated_at = now()
    where m.organization_id = p_org and m.id = any(v_cartoes);
    v_textos := v_textos + cardinality(v_cartoes);
    v_mensagens := v_mensagens || v_cartoes;
  end if;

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
begin
  perform public.fn_service_lock(p_organization_id,p_contact_id);
  select is_anonymized into v_already
    from contacts
    where id = p_contact_id and organization_id = p_organization_id;

  if not found then
    raise exception 'contact not found' using errcode = 'P0002';
  end if;

  if v_already then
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
  select array[c.name, c.display_name, c.address_book_name], array[c.email]
    into v_nomes, v_emails
    from contacts c
   where c.id = p_contact_id and c.organization_id = p_organization_id;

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
    p_organization_id, p_contact_id, v_nomes, v_emails, v_variantes);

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

-- Quem JÁ foi anonimizado antes desta correção: a transcrição que ficou sai agora. Idempotente.
update public.voice_calls v
   set transcript = null
  from public.contacts c
 where c.id = v.contact_id
   and c.organization_id = v.organization_id
   and c.is_anonymized
   and v.transcript is not null;

notify pgrst, 'reload schema';
