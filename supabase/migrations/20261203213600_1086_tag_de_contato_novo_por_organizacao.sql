-- manifest: Porte da 9611 do oficial (1.132.0, #5558; ideia do #5441): a ficha que NASCE em `fn_upsert_wa_contact` recebe a tag escolhida pela organização em `organizations.settings.crm.tag_de_contato_novo` (Configurações › Tags); chave ausente, vazia ou que não é texto deixa a ficha nascer com `tags = '{}'` como antes. Desligada de fábrica, sem backfill, ficha que já existe nunca é tocada. Corpo = última definição do baseline (igual à 9043) + as duas mudanças da 9611 + `pg_temp` no search_path (1008). Gate: `tests/invariants/tag-de-contato-novo.test.ts`.
-- 1086 — Tag de contato novo, por organização (porte da 9611 do oficial, fork Hiperbold).
--
-- O pedido. Quem tria por etiqueta quer saber, na lista, quem escreveu pela primeira vez. A organização
-- escolhe uma tag (Configurações › Tags › «Tag para contato novo»), e toda ficha que NASCE recebe essa tag.
--
-- O desenho. A opção mora em `organizations.settings.crm.tag_de_contato_novo`, ao lado das listas de
-- contato interno e da equipe; quem grava é `app/actions/settings/definirTagDeContatoNovo.ts`, pela
-- `fn_atualizar_setting_da_organizacao` (D-132). A função abaixo lê a chave UMA vez, só no ramo de INSERT:
-- a ficha que já existe nunca passa por esta leitura, então não há como sobrescrever tag posta à mão nem
-- marcar quem já estava lá. Normalização de `normalizarTag` (lib/contacts/tag-normalizada.ts): aparada,
-- minúscula, até 40 — repetida aqui para um `settings` escrito por outro caminho.
--
-- Quem recebe: todo chamador da função — ingestão WAHA, UAZAPI, Zernio (WhatsApp), API oficial da Meta
-- (recebida e agenda do app), importação da agenda do celular e do histórico, contato compartilhado e o
-- `start_conversation` do MCP. O Instagram e o Messenger do fork nascem em `upsertSocialContact`
-- (lib/channels/zernio/ingest.ts), que aplica a mesma leitura em TypeScript. Etiqueta apagada ou
-- renomeada na tela de Tags não quebra nada: `tags` é `text[]` sem chave estrangeira, e a próxima ficha
-- nasce com o nome gravado aqui.
--
-- Assinatura, `security definer` e grants iguais (reafirmados no fim, idempotentes).
--
-- No baseline: apêndice idêntico, antes da VARREDURA anon (cria função).

create or replace function public.fn_upsert_wa_contact(
  p_org uuid, p_kind text, p_phone text, p_lid text, p_chat_id text, p_notify text
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
  v_extra uuid;
  v_conflito text;
  v_lid text := nullif(regexp_replace(coalesce(p_lid, ''), '@.*$', ''), '');
  v_phone text := nullif(p_phone, '');
  v_canon text;
  v_digits text;
  v_alt text;
  v_telefone_antes text;
  v_tag text;
begin
  -- Celular BR de 12 dígitos (local 6–9) ganha o nono. A grafia sem o 9 fica
  -- em v_alt só para a BUSCA — não se escreve mais.
  if v_phone is not null then
    v_digits := regexp_replace(v_phone, '\D', '', 'g');
    if v_digits ~ '^55[1-9][0-9][6-9][0-9]{7}$' then
      v_alt := '+' || v_digits;
      v_phone := '+55' || substring(v_digits from 3 for 2) || '9' || substring(v_digits from 5);
    elsif v_digits ~ '^55[1-9][0-9]9[6-9][0-9]{7}$' then
      v_phone := '+' || v_digits;
      v_alt := '+55' || substring(v_digits from 3 for 2) || substring(v_digits from 6);
    end if;
    v_canon := public.fn_telefone_canonico(v_phone);
  end if;

  if v_lid is not null then
    select id into v_id from public.contacts
     where organization_id = p_org and wa_lid = v_lid and is_merged_into is null
     limit 1;
    if v_id is null then
      select t.contact_id, t.id into v_id, v_extra
        from public.contact_phones t
        join public.contacts c on c.id = t.contact_id and c.organization_id = t.organization_id
       where t.organization_id = p_org and t.wa_lid = v_lid and c.is_merged_into is null
       limit 1;
    end if;
  end if;

  if v_id is null and v_phone is not null then
    select id into v_id from public.contacts
     where organization_id = p_org and is_merged_into is null
       and phone_number in (v_phone, v_alt)
     order by case when phone_number = v_phone then 0 else 1 end
     limit 1;
  end if;

  if v_id is null and v_canon is not null then
    select t.contact_id, t.id into v_id, v_extra
      from public.contact_phones t
      join public.contacts c on c.id = t.contact_id and c.organization_id = t.organization_id
     where t.organization_id = p_org and t.phone_number = v_canon and c.is_merged_into is null
     limit 1;
  end if;

  -- Achada pelo `lid` do principal, com um número que já é extra DESTA ficha:
  -- é o extra falando, não um principal novo.
  if v_id is not null and v_extra is null and v_canon is not null then
    select t.id into v_extra from public.contact_phones t
     where t.organization_id = p_org and t.contact_id = v_id and t.phone_number = v_canon;
  end if;

  if v_extra is not null then
    -- O `lid` de quem escreveu fica com o extra, se ainda não é de ninguém.
    update public.contact_phones t set
      wa_lid = case
        when t.wa_lid is null and v_lid is not null
         and not exists (select 1 from public.contacts c
                          where c.organization_id = p_org and c.is_merged_into is null and c.wa_lid = v_lid)
         and not exists (select 1 from public.contact_phones o
                          where o.organization_id = p_org and o.wa_lid = v_lid)
        then v_lid else t.wa_lid end,
      whatsapp = case when v_canon is not null and t.phone_number = v_canon then 'sim' else t.whatsapp end
     where t.id = v_extra and t.organization_id = p_org;

    update public.contacts set
      display_name = coalesce(display_name, nullif(p_notify, '')),
      updated_at = now()
    where id = v_id and organization_id = p_org;
    return v_id;
  end if;

  if v_id is not null and v_phone is not null and (
    exists (
      select 1 from public.contacts
       where organization_id = p_org and phone_number = v_phone
         and is_merged_into is null and id <> v_id
    ) or exists (
      select 1 from public.contact_phones t
       where t.organization_id = p_org and t.phone_number = v_canon and t.contact_id <> v_id
    )
  ) then
    v_conflito := v_phone;
    v_phone := null;
  end if;

  if v_id is not null then
    -- (#3315) O estado ANTES da gravação, com a linha JÁ travada: é ele que
    -- decide se houve TRANSIÇÃO de vazio para preenchido. `phone_number = v_alt`
    -- não é transição — é a promoção da grafia de 12 para a canônica de 13, do
    -- MESMO número que já estava na ficha, e não "um contato ganhou telefone".
    select phone_number into v_telefone_antes
      from public.contacts where id = v_id for update;

    update public.contacts set
      -- Promove 12→13 quando é a MESMA pessoa e o canônico está livre.
      -- Outro número (pessoa diferente) continua intocável.
      phone_number = case
        when v_phone is not null and (phone_number is null or phone_number = v_alt) then v_phone
        else phone_number
      end,
      phone_whatsapp = case
        when v_phone is not null and (phone_number is null or phone_number in (v_phone, v_alt)) then 'sim'
        else phone_whatsapp
      end,
      display_name = coalesce(display_name, nullif(p_notify, '')),
      source_metadata = source_metadata
        || case when v_lid is not null then jsonb_build_object('waha_lid', v_lid) else '{}'::jsonb end
        || case when p_chat_id is not null then jsonb_build_object('waha_chat_id', p_chat_id) else '{}'::jsonb end
        || case when nullif(p_notify, '') is not null then jsonb_build_object('notify_name', p_notify) else '{}'::jsonb end
        || case when v_conflito is not null then jsonb_build_object('telefone_em_conflito', v_conflito) else '{}'::jsonb end,
      updated_at = now()
    where id = v_id;

    -- (#3315) `contact.phone_added` sai da MESMA transação da gravação, e só
    -- quando ELA preencheu a ficha que estava vazia — a regra que este gatilho
    -- dispara lê o contato para decidir, e a guarda `no_phone` mata com
    -- `no_phone` quem chega sem número. Emitir antes da gravação entregaria à
    -- regra um contato ainda vazio — e o defeito é MUDO.
    --
    -- Sem disparo em dobro: emitiu aqui, o `update` de `lib/channels/zernio/ingest.ts`
    -- (que exige `phone_number is null`) já não casa linha nenhuma e não emite.
    if v_phone is not null and v_telefone_antes is null then
      perform public.emit_event(
        'contact.phone_added', 'contact', v_id,
        jsonb_build_object('phone_number', v_phone), '{}'::jsonb, p_org);
    end if;

    return v_id;
  end if;

  -- (1086, porte da 9611 do oficial) A tag de contato novo da organização: só a ficha
  -- que NASCE aqui a recebe, e só se a organização ligou a opção. Desligada
  -- (chave ausente, vazia ou que não é texto) a ficha nasce sem tag, como
  -- sempre. Mesma régua de `normalizarTag` (lib/contacts/tag-normalizada.ts):
  -- aparada, minúscula, até 40.
  select case when jsonb_typeof(o.settings #> '{crm,tag_de_contato_novo}') = 'string'
           then nullif(left(lower(btrim(o.settings #>> '{crm,tag_de_contato_novo}')), 40), '')
         end
    into v_tag
    from public.organizations o where o.id = p_org;

  begin
    insert into public.contacts (organization_id, phone_number, phone_whatsapp, source, consent, tags, source_metadata, display_name)
    values (p_org, v_phone, case when v_phone is not null then 'sim' end, 'whatsapp', '{}'::jsonb,
      case when v_tag is null then '{}'::text[] else array[v_tag] end,
      case when v_lid is not null
        then jsonb_build_object('waha_lid', v_lid, 'waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, ''))
        else jsonb_build_object('waha_chat_id', p_chat_id, 'notify_name', nullif(p_notify, '')) end,
      nullif(p_notify, ''))
    returning id into v_id;
    return v_id;
  exception when unique_violation then
    -- A corrida perdida: quem ganhou pode ter gravado o número como principal
    -- OU como extra (a regra "um número, uma ficha" também levanta 23505).
    select id into v_id from public.contacts
     where organization_id = p_org and is_merged_into is null
       and (
         (v_phone is not null and phone_number = v_phone)
         or (v_alt is not null and phone_number = v_alt)
         or (v_lid is not null and wa_lid = v_lid)
       )
     order by case when phone_number = v_phone then 0 else 1 end
     limit 1;
    if v_id is null then
      select t.contact_id into v_id
        from public.contact_phones t
        join public.contacts c on c.id = t.contact_id and c.organization_id = t.organization_id
       where t.organization_id = p_org and c.is_merged_into is null
         and ((v_canon is not null and t.phone_number = v_canon)
              or (v_lid is not null and t.wa_lid = v_lid))
       limit 1;
    end if;
    return v_id;
  end;
end; $$;

revoke all on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_upsert_wa_contact(uuid, text, text, text, text, text) to service_role;
