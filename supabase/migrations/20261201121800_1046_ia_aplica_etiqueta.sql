-- manifest: **"IA aplica sozinha" por etiqueta e sugestões de etiqueta da IA (fork Hiperbold, C20 do v49).** Cada entrada de `organizations.settings.tags` ganha `ia_aplica` (ausente = falso): marcada, o agente de IA aplica a etiqueta sozinho; desmarcada, ele só SUGERE, e a sugestão nasce em `ai_tag_suggestions` para a equipe aprovar ou recusar em IA › Sugestões. Backfill ÚNICO (só roda enquanto `fn_definir_ia_aplica_etiqueta` não existe): toda etiqueta que já existe no vocabulário da tela (curadas, sementes, em uso e regras `add_tag`) fica marcada, então nada que a IA já aplicava muda; só etiqueta nova nasce desmarcada. `fn_definir_ia_aplica_etiqueta` grava a marca com a linha travada (só service_role). Espelho no apêndice do `supabase/baseline.sql`.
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

-- (2) Backfill ÚNICO: as etiquetas que já existem continuam automáticas. Guardado pela
-- existência da função criada logo abaixo: roda na primeira aplicação (banco antigo ou novo) e
-- nunca mais — reaplicar o baseline no `update.sh` não pode marcar a etiqueta criada depois.
do $hb_1046_backfill$
declare
  r        record;
  v_curadas jsonb;
  v_novas   jsonb;
  v_extras  jsonb;
begin
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'fn_definir_ia_aplica_etiqueta'
  ) then
    return;
  end if;

  for r in select o.id, coalesce(o.settings, '{}'::jsonb) as s from public.organizations o for update loop
    v_curadas := case when jsonb_typeof(r.s -> 'tags') = 'array' then r.s -> 'tags' else '[]'::jsonb end;

    -- (a) as curadas ganham a marca (texto vira objeto; quem já tem a chave fica como está).
    select coalesce(jsonb_agg(
             case
               when jsonb_typeof(e.v) = 'string' and btrim(e.v #>> '{}') <> ''
                 then jsonb_build_object('tag', btrim(e.v #>> '{}'), 'ia_aplica', true)
               when jsonb_typeof(e.v) = 'object' and coalesce(btrim(e.v ->> 'tag'), '') <> '' and not (e.v ? 'ia_aplica')
                 then e.v || jsonb_build_object('ia_aplica', true)
               else e.v
             end order by e.ord), '[]'::jsonb)
      into v_novas
      from jsonb_array_elements(v_curadas) with ordinality as e(v, ord);

    -- (b) o resto do vocabulário da tela (sementes, em uso, regras `add_tag`) ENTRA no vocabulário
    -- curado já marcado — a mesma união de `fn_vocabulario_de_tags_pagina`, grafia com caixa vencendo.
    select coalesce(jsonb_agg(jsonb_build_object('tag', x.tag, 'ia_aplica', true) order by x.chave), '[]'::jsonb)
      into v_extras
      from (
        select (array_agg(b.tag order by (b.tag = lower(b.tag)), b.tag))[1] as tag, lower(b.tag) as chave
          from (
            select btrim(semente #>> '{}') as tag
              from jsonb_array_elements(
                     case when jsonb_typeof(r.s -> 'canonical_conversation_tags') = 'array'
                          then r.s -> 'canonical_conversation_tags' else '[]'::jsonb end) as semente
            union all
            select btrim(t.valor) from public.contacts c, unnest(coalesce(c.tags, '{}'::text[])) as t(valor)
             where c.organization_id = r.id
            union all
            select btrim(t.valor) from public.crm_leads l, unnest(coalesce(l.tags, '{}'::text[])) as t(valor)
             where l.organization_id = r.id
            union all
            select btrim(t.valor) from public.conversations v, unnest(coalesce(v.tags, '{}'::text[])) as t(valor)
             where v.organization_id = r.id
            union all
            select btrim(etiqueta.valor #>> '{}')
              from public.automation_rules ar
              cross join lateral jsonb_array_elements(coalesce(ar.actions, '[]'::jsonb)) as acao(valor)
              cross join lateral jsonb_array_elements(
                case when jsonb_typeof(acao.valor -> 'config' -> 'tags') = 'array'
                     then acao.valor -> 'config' -> 'tags' else '[]'::jsonb end) as etiqueta(valor)
             where ar.organization_id = r.id and acao.valor ->> 'type' = 'add_tag'
          ) b
         where b.tag is not null and b.tag <> '' and char_length(b.tag) <= 60
         group by lower(b.tag)
      ) x
     where not exists (
       select 1 from jsonb_array_elements(v_novas) as c(v)
        where lower(btrim(coalesce(c.v ->> 'tag', c.v #>> '{}'))) = x.chave
     );

    if v_novas is distinct from v_curadas or jsonb_array_length(v_extras) > 0 then
      update public.organizations o
         set settings = jsonb_set(r.s, '{tags}', v_novas || v_extras, true)
       where o.id = r.id;
    end if;
  end loop;
end
$hb_1046_backfill$;

-- (3) Marcar/desmarcar "IA aplica sozinha" numa etiqueta, com a linha da organização travada
-- (mesmo molde da 1023). Etiqueta em uso fora da lista curada entra nela ao ser MARCADA — marcar
-- é curar, como dar cor. Desmarcar o que não está na lista não muda nada (ausente já é falso).
create or replace function public.fn_definir_ia_aplica_etiqueta(
  p_org    uuid,
  p_tag    text,
  p_ligado boolean,
  p_teto   integer
) returns text
    language plpgsql
    volatile
    security definer
    set search_path to 'public', 'pg_temp'
as $$
declare
  v_settings jsonb;
  v_curadas  jsonb;
  v_nome     text := btrim(coalesce(p_tag, ''));
  v_achou    boolean;
begin
  if p_org is null or p_ligado is null or v_nome = '' or char_length(v_nome) > 60 then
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

  v_curadas := case when jsonb_typeof(v_settings -> 'tags') = 'array' then v_settings -> 'tags' else '[]'::jsonb end;

  select exists (
    select 1 from jsonb_array_elements(v_curadas) as e(v)
     where lower(btrim(coalesce(e.v ->> 'tag', e.v #>> '{}'))) = lower(v_nome)
  ) into v_achou;

  if v_achou then
    select jsonb_agg(
             case when lower(btrim(coalesce(e.v ->> 'tag', e.v #>> '{}'))) = lower(v_nome)
                  then (case when jsonb_typeof(e.v) = 'string' then jsonb_build_object('tag', btrim(e.v #>> '{}'))
                             else e.v end) || jsonb_build_object('ia_aplica', p_ligado)
                  else e.v end
             order by e.ord)
      into v_curadas
      from jsonb_array_elements(v_curadas) with ordinality as e(v, ord);
  elsif p_ligado then
    if jsonb_array_length(v_curadas) >= coalesce(p_teto, 200) then
      return 'limite';
    end if;
    v_curadas := v_curadas || jsonb_build_array(jsonb_build_object('tag', v_nome, 'ia_aplica', true));
  else
    return 'definida';
  end if;

  update public.organizations o
     set settings = jsonb_set(v_settings, '{tags}', v_curadas, true)
   where o.id = p_org;
  return 'definida';
end;
$$;

comment on function public.fn_definir_ia_aplica_etiqueta(uuid, text, boolean, integer) is
  'Marca ou desmarca "IA aplica sozinha" (ia_aplica) numa etiqueta de organizations.settings.tags, com a linha travada. Devolve definida | limite | organizacao_nao_encontrada. Servidor, manager da organização ou admin de plataforma; senão 42501.';

revoke execute on function public.fn_definir_ia_aplica_etiqueta(uuid, text, boolean, integer)
  from public, anon, authenticated;
grant execute on function public.fn_definir_ia_aplica_etiqueta(uuid, text, boolean, integer)
  to service_role;

notify pgrst, 'reload schema';
