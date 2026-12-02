-- manifest: **"IA aplica sozinha" por etiqueta e sugestões de etiqueta da IA (fork Hiperbold, C20 do v49).** As etiquetas marcadas ficam num campo à parte, `organizations.settings.tags_ia_aplica` (chaves `left(lower(btrim(nome)), 40)`); marcada, o agente de IA aplica a etiqueta sozinho; desmarcada, ele só SUGERE, e a sugestão nasce em `ai_tag_suggestions` para a equipe aprovar ou recusar em IA › Sugestões. Backfill ÚNICO guardado por um marcador no comentário de `fn_definir_ia_aplica_etiqueta`, gravado no mesmo `do` do backfill (os dois caem ou ficam juntos no `update.sh`): toda etiqueta que já existe no vocabulário da tela (curadas, sementes, em uso e regras `add_tag`) fica marcada no campo à parte, sem tocar a lista curada; só etiqueta nova nasce desmarcada. A função marca/desmarca com a linha travada (só service_role) e devolve definida | sem_mudanca | nao_existe | organizacao_nao_encontrada. Espelho no apêndice do `supabase/baseline.sql`.
-- Cria função: entra ANTES da VARREDURA anon.

-- (1) A fila das sugestões. Um alvo só por linha (contato, negócio OU conversa), cada um com FK:
-- a sugestão some com o alvo apagado, em vez de apontar para o nada.
create table if not exists public.ai_tag_suggestions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contact_id uuid references public.contacts(id) on delete cascade,
  lead_id uuid references public.crm_leads(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete cascade,
  tag text not null,
  proposed_by_agent_id uuid references public.ai_agents(id) on delete set null,
  status text not null default 'pending',
  proposed_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by_user_id uuid references auth.users(id) on delete set null,
  -- Por que a equipe recusou: o laço de retorno (onde a IA erra ao etiquetar).
  motivo_recusa text,
  constraint ai_tag_suggestions_um_alvo check (num_nonnulls(contact_id, lead_id, conversation_id) = 1),
  constraint ai_tag_suggestions_status_check check (status in ('pending', 'accepted', 'dismissed')),
  constraint ai_tag_suggestions_tag_tamanho check (char_length(btrim(tag)) between 1 and 60),
  constraint ai_tag_suggestions_motivo_tamanho check (motivo_recusa is null or char_length(motivo_recusa) <= 300),
  constraint ai_tag_suggestions_decisao_coerente check ((status = 'pending') = (decided_at is null))
);

-- A IA não repete a mesma sugestão pendente a cada turno: uma por alvo + etiqueta.
create unique index if not exists ai_tag_suggestions_pendente_unica
  on public.ai_tag_suggestions (organization_id, coalesce(contact_id, lead_id, conversation_id), lower(btrim(tag)))
  where status = 'pending';
create index if not exists idx_ai_tag_suggestions_org_status
  on public.ai_tag_suggestions (organization_id, status, proposed_at desc);

alter table public.ai_tag_suggestions enable row level security;

-- A equipe LÊ pela sessão (RLS por organização). Quem escreve é o servidor (service role):
-- a IA ao sugerir e a rota de decisão, que revalida papel e organização antes.
drop policy if exists tenant_isolation_ai_tag_suggestions_select on public.ai_tag_suggestions;
create policy tenant_isolation_ai_tag_suggestions_select on public.ai_tag_suggestions
  for select to authenticated
  using (organization_id in (select public.fn_user_org_ids()));

revoke all on public.ai_tag_suggestions from public, anon, authenticated, service_role;
grant select on public.ai_tag_suggestions to authenticated;
grant select, insert, update, delete on public.ai_tag_suggestions to service_role;

comment on table public.ai_tag_suggestions is
  'Migration 1046 (fork Hiperbold): etiqueta que o agente de IA quis pôr e não está marcada "IA aplica sozinha" no vocabulário. A equipe aprova (a etiqueta é aplicada) ou recusa em IA › Sugestões; os dois são auditados. Um alvo por linha, uma pendente por alvo + etiqueta.';

-- (2) Marcar/desmarcar "IA aplica sozinha" numa etiqueta, com a linha da organização travada
-- (mesmo molde da 1023). Grava SÓ `settings.tags_ia_aplica`; a lista curada não é tocada.
-- Marcar exige que o nome exista no vocabulário inteiro da tela (curadas, sementes, em uso,
-- regras `add_tag`): senão `nao_existe`. Nada a mudar: `sem_mudanca` (quem chama não audita).
-- A versão de 4 argumentos (que curava a etiqueta ao marcar) sai.
drop function if exists public.fn_definir_ia_aplica_etiqueta(uuid, text, boolean, integer);

create or replace function public.fn_definir_ia_aplica_etiqueta(
  p_org    uuid,
  p_tag    text,
  p_ligado boolean
) returns text
    language plpgsql
    volatile
    security definer
    set search_path to 'public', 'pg_temp'
as $$
declare
  v_settings jsonb;
  v_marcadas jsonb;
  -- A mesma normalização de `fn_acrescentar_etiqueta_ao_vocabulario` (1023).
  v_nome     text := left(lower(btrim(coalesce(p_tag, ''))), 40);
  v_existe   boolean;
begin
  if p_org is null or p_ligado is null or v_nome = '' then
    raise exception 'etiqueta_argumento_invalido' using errcode = '22023';
  end if;
  if not public.fn_billing_e_servidor()
     and not public.fn_role_at_least(p_org, 'manager')
     and not public.fn_is_platform_admin()
  then
    raise exception 'etiqueta_sem_permissao' using errcode = '42501';
  end if;

  select coalesce(o.settings, '{}'::jsonb) into v_settings
    from public.organizations o
   where o.id = p_org
     for update;
  if not found then
    return 'organizacao_nao_encontrada';
  end if;

  v_marcadas := case when jsonb_typeof(v_settings -> 'tags_ia_aplica') = 'array'
                     then v_settings -> 'tags_ia_aplica' else '[]'::jsonb end;

  if exists (
    select 1 from jsonb_array_elements_text(v_marcadas) as e(v)
     where left(lower(btrim(e.v)), 40) = v_nome
  ) then
    if p_ligado then
      return 'sem_mudanca';
    end if;
    select coalesce(jsonb_agg(e.v order by e.ord), '[]'::jsonb)
      into v_marcadas
      from jsonb_array_elements(v_marcadas) with ordinality as e(v, ord)
     where left(lower(btrim(coalesce(e.v #>> '{}', ''))), 40) <> v_nome;
  else
    if not p_ligado then
      return 'sem_mudanca';
    end if;

    -- O nome tem de existir no vocabulário da tela. Do mais barato ao mais caro.
    v_existe := exists (
      select 1
        from jsonb_array_elements(
               case when jsonb_typeof(v_settings -> 'tags') = 'array' then v_settings -> 'tags' else '[]'::jsonb end) as c(v)
       where left(lower(btrim(case jsonb_typeof(c.v) when 'string' then c.v #>> '{}'
                                                     when 'object' then coalesce(c.v ->> 'tag', '')
                                                     else '' end)), 40) = v_nome
    ) or exists (
      select 1
        from jsonb_array_elements_text(
               case when jsonb_typeof(v_settings -> 'canonical_conversation_tags') = 'array'
                    then v_settings -> 'canonical_conversation_tags' else '[]'::jsonb end) as s(v)
       where left(lower(btrim(s.v)), 40) = v_nome
    );
    -- Em uso, pela forma já normalizada (o índice GIN de `tags` responde)…
    if not v_existe then
      v_existe := exists (select 1 from public.contacts c where c.organization_id = p_org and c.tags @> array[v_nome])
               or exists (select 1 from public.crm_leads l where l.organization_id = p_org and l.tags @> array[v_nome])
               or exists (select 1 from public.conversations v where v.organization_id = p_org and v.tags @> array[v_nome]);
    end if;
    -- …e pela grafia legada (caixa mista, espaço), que só a varredura alcança.
    if not v_existe then
      v_existe := exists (
                    select 1 from public.contacts c, unnest(coalesce(c.tags, '{}'::text[])) as t(v)
                     where c.organization_id = p_org and left(lower(btrim(t.v)), 40) = v_nome)
               or exists (
                    select 1 from public.crm_leads l, unnest(coalesce(l.tags, '{}'::text[])) as t(v)
                     where l.organization_id = p_org and left(lower(btrim(t.v)), 40) = v_nome)
               or exists (
                    select 1 from public.conversations v, unnest(coalesce(v.tags, '{}'::text[])) as t(valor)
                     where v.organization_id = p_org and left(lower(btrim(t.valor)), 40) = v_nome);
    end if;
    if not v_existe then
      v_existe := exists (
        select 1
          from public.automation_rules ar
          cross join lateral jsonb_array_elements(
            case when jsonb_typeof(ar.actions) = 'array' then ar.actions else '[]'::jsonb end) as acao(valor)
          cross join lateral jsonb_array_elements(
            case when jsonb_typeof(acao.valor -> 'config' -> 'tags') = 'array'
                 then acao.valor -> 'config' -> 'tags' else '[]'::jsonb end) as etiqueta(valor)
         where ar.organization_id = p_org
           and acao.valor ->> 'type' = 'add_tag'
           and left(lower(btrim(coalesce(etiqueta.valor #>> '{}', ''))), 40) = v_nome
      );
    end if;
    if not v_existe then
      return 'nao_existe';
    end if;

    v_marcadas := v_marcadas || to_jsonb(v_nome);
  end if;

  update public.organizations o
     set settings = jsonb_set(v_settings, '{tags_ia_aplica}', v_marcadas, true)
   where o.id = p_org;
  return 'definida';
end;
$$;

revoke execute on function public.fn_definir_ia_aplica_etiqueta(uuid, text, boolean)
  from public, anon, authenticated;
grant execute on function public.fn_definir_ia_aplica_etiqueta(uuid, text, boolean)
  to service_role;

-- (3) Backfill ÚNICO. As etiquetas que já existem no dia da migração continuam automáticas: a
-- marca vai para o campo À PARTE `organizations.settings.tags_ia_aplica` (chaves
-- `left(lower(btrim(nome)), 40)`), e NÃO para a lista curada `settings.tags` — o backfill não
-- cura nada, não gasta o teto de 200 da lista curada e não faz etiqueta nenhuma virar "do
-- vocabulário" por causa dele.
--
-- ⚠️ O MARCADOR CAI JUNTO COM O BACKFILL. O `update.sh` aplica o baseline com `psql` sem
-- `ON_ERROR_STOP` e sem transação única. A guarda não é a existência da função (criada acima, em
-- outra instrução: um backfill que falhasse ficaria perdido para sempre), e sim o marcador
-- `[backfill_1046_feito]` no COMMENT da função, gravado DENTRO deste mesmo `do`: backfill e marcador caem
-- ou ficam juntos. `create or replace` preserva o comentário, então a segunda passada do
-- baseline pula o backfill e etiqueta criada depois NÃO é remarcada. O comentário da função só é
-- escrito aqui — um `comment on function` solto apagaria o marcador.
do $hb_1046_backfill$
declare
  r          record;
  v_marcadas jsonb;
begin
  if coalesce(obj_description('public.fn_definir_ia_aplica_etiqueta(uuid,text,boolean)'::regprocedure, 'pg_proc'), '')
     not like '%[backfill_1046_feito]%'
  then
    for r in select o.id, coalesce(o.settings, '{}'::jsonb) as s from public.organizations o for update loop
      -- O vocabulário da tela (a mesma união de `fn_vocabulario_de_tags_pagina`): curadas,
      -- sementes, em uso (contatos, negócios, conversas) e regras `add_tag`. Mais o que já
      -- estiver no campo (nada, salvo banco de desenvolvimento).
      select coalesce(jsonb_agg(x.chave order by x.chave), '[]'::jsonb)
        into v_marcadas
        from (
          select distinct left(lower(btrim(b.tag)), 40) as chave
            from (
              select case jsonb_typeof(c.v) when 'string' then c.v #>> '{}'
                                            when 'object' then c.v ->> 'tag' end as tag
                from jsonb_array_elements(
                       case when jsonb_typeof(r.s -> 'tags') = 'array' then r.s -> 'tags' else '[]'::jsonb end) as c(v)
              union all
              select semente.v
                from jsonb_array_elements_text(
                       case when jsonb_typeof(r.s -> 'canonical_conversation_tags') = 'array'
                            then r.s -> 'canonical_conversation_tags' else '[]'::jsonb end) as semente(v)
              union all
              select marcada.v
                from jsonb_array_elements_text(
                       case when jsonb_typeof(r.s -> 'tags_ia_aplica') = 'array'
                            then r.s -> 'tags_ia_aplica' else '[]'::jsonb end) as marcada(v)
              union all
              select t.valor from public.contacts c, unnest(coalesce(c.tags, '{}'::text[])) as t(valor)
               where c.organization_id = r.id
              union all
              select t.valor from public.crm_leads l, unnest(coalesce(l.tags, '{}'::text[])) as t(valor)
               where l.organization_id = r.id
              union all
              select t.valor from public.conversations v, unnest(coalesce(v.tags, '{}'::text[])) as t(valor)
               where v.organization_id = r.id
              union all
              select etiqueta.valor #>> '{}'
                from public.automation_rules ar
                cross join lateral jsonb_array_elements(
                  case when jsonb_typeof(ar.actions) = 'array' then ar.actions else '[]'::jsonb end) as acao(valor)
                cross join lateral jsonb_array_elements(
                  case when jsonb_typeof(acao.valor -> 'config' -> 'tags') = 'array'
                       then acao.valor -> 'config' -> 'tags' else '[]'::jsonb end) as etiqueta(valor)
               where ar.organization_id = r.id and acao.valor ->> 'type' = 'add_tag'
            ) b
           where b.tag is not null and btrim(b.tag) <> ''
        ) x;

      if jsonb_array_length(v_marcadas) > 0 then
        update public.organizations o
           set settings = jsonb_set(coalesce(o.settings, '{}'::jsonb), '{tags_ia_aplica}', v_marcadas, true)
         where o.id = r.id;
      end if;
    end loop;
  end if;

  execute format('comment on function public.fn_definir_ia_aplica_etiqueta(uuid, text, boolean) is %L',
                 'Marca ou desmarca "IA aplica sozinha" numa etiqueta: grava a chave left(lower(btrim(nome)), 40) em organizations.settings.tags_ia_aplica, com a linha travada; a lista curada (settings.tags) não é tocada. Devolve definida | sem_mudanca | nao_existe (marcar nome fora do vocabulário da tela) | organizacao_nao_encontrada. Servidor, manager da organização ou admin de plataforma; senão 42501. [backfill_1046_feito]');
end
$hb_1046_backfill$;


-- LGPD: anonimizar o contato apaga as sugestões de etiqueta dele, do negócio e da conversa dele.
-- A cascata já zera contacts.tags e crm_leads.tags; a sugestão pendente ("inadimplente" etc.) diria
-- o mesmo sobre a pessoa. Mesmo padrão da 0806 (fn_apaga_cliques_ctwa_de_contato_anonimizado).
create or replace function public.fn_apaga_sugestoes_de_etiqueta_de_contato_anonimizado()
  returns trigger
  language plpgsql
  security definer
  set search_path to pg_temp
as $$
begin
  delete from public.ai_tag_suggestions s
   where s.organization_id = new.organization_id
     and (
       s.contact_id = new.id
       or s.lead_id in (select l.id from public.crm_leads l
                         where l.organization_id = new.organization_id and l.contact_id = new.id)
       or s.conversation_id in (select c.id from public.conversations c
                                 where c.organization_id = new.organization_id and c.contact_id = new.id)
     );
  return new;
end$$;

revoke execute on function public.fn_apaga_sugestoes_de_etiqueta_de_contato_anonimizado() from public, anon, authenticated;

drop trigger if exists trg_contacts_anonimizado_apaga_sugestoes_de_etiqueta on public.contacts;
create trigger trg_contacts_anonimizado_apaga_sugestoes_de_etiqueta
  after update of is_anonymized on public.contacts
  for each row
  when (new.is_anonymized = true and coalesce(old.is_anonymized, false) = false)
  execute function public.fn_apaga_sugestoes_de_etiqueta_de_contato_anonimizado();

notify pgrst, 'reload schema';
