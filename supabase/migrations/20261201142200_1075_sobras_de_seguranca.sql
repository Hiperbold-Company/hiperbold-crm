-- manifest: **Cinco sobras de segurança.** `fn_definir_servidor_mcp_externo` deixa de aceitar o admin da organização (só servidor ou admin de plataforma de escopo full); ocultar/mostrar modelo de proposta passa a acrescentar/tirar o slug dentro do banco com a linha travada (`fn_modelo_de_proposta_ocultar`), sem ler a lista no Node; REFERENCES, TRIGGER e TRUNCATE saem de `anon`/`authenticated` em toda tabela de `public` e do default ACL de tabelas; `fn_modulo_dados_compilar` recusa nome de tabela acima de 63 bytes (`modulo_nome_de_tabela_longo_demais`) em vez de deixar o Postgres truncar. Prova em `tests/invariants/sobras-de-seguranca.test.ts`.
-- 1075 — Sobras de segurança apontadas pela auditoria.
--
-- 1. `fn_definir_servidor_mcp_externo` (base: a ÚLTIMA definição, 1072) usava o núcleo comum
--    `fn_settings_da_organizacao_exigir_permissao`, que aceita também o admin da organização. Agora a
--    checagem é própria: `fn_billing_e_servidor()` ou `fn_is_platform_admin_full()` (suporte somente
--    leitura não grava, como desde a 0992). O resto da função não muda.
-- 2. `fn_modelo_de_proposta_ocultar(p_org, p_slug, p_ocultar)`: a rota de modelos de proposta lia
--    `settings.proposals.modelos_ocultos` no Node e gravava a lista depois; duas ações simultâneas
--    perdiam uma. O acrescentar/tirar acontece aqui, sobre a linha travada.
-- 3. REFERENCES e TRIGGER (e TRUNCATE, por cinto) de `anon`/`authenticated` saem de toda tabela de
--    `public` e do default ACL de tabelas. Nenhum uso legítimo: toda FK e todo gatilho são criados pelo
--    dono. SELECT/INSERT/UPDATE/DELETE não mudam.
-- 4. `fn_modulo_dados_compilar` (base: a ÚLTIMA definição, 1070) recusa nome de tabela acima de 63
--    bytes em vez de deixar o Postgres cortar (dois módulos com o mesmo prefixo cairiam na mesma tabela).
--
-- No baseline: as funções e o default ACL ficam antes da VARREDURA anon; a varredura das tabelas fica no
-- fim do arquivo (antes do bloco da 1008), para alcançar também as tabelas criadas no apêndice.

-- ---- 1 ----
create or replace function public.fn_definir_servidor_mcp_externo(
  p_org             uuid,
  p_endpoint        text,
  p_chave_encrypted bytea,
  p_chave_iv        bytea,
  p_chave_tag       bytea,
  p_chave_last4     text
) returns integer
    language plpgsql
    volatile
    security definer
    set search_path to 'public', 'pg_temp'
as $$
declare
  v_settings jsonb;
  v_registro boolean := p_endpoint is not null and btrim(p_endpoint) <> '';
  v_linhas   integer;
begin
  if p_org is null then
    raise exception 'setting_da_organizacao_argumento_nulo' using errcode = '22023';
  end if;
  -- Endpoint e chave cifrada andam juntos: ou os dois, ou nenhum.
  if v_registro then
    if p_chave_encrypted is null or p_chave_iv is null or p_chave_tag is null then
      raise exception 'servidor_mcp_externo_meio_estado' using errcode = '22023';
    end if;
  elsif p_chave_encrypted is not null or p_chave_iv is not null or p_chave_tag is not null
        or p_chave_last4 is not null
  then
    raise exception 'servidor_mcp_externo_meio_estado' using errcode = '22023';
  end if;

  -- 1075: o servidor MCP externo é decisão de quem administra a INSTALAÇÃO (ou do servidor), não
  -- do admin da organização: o núcleo comum de settings aceitava os dois. `is not true` porque
  -- `fn_billing_e_servidor()` já devolveu NULL uma vez (comentário dela, migration 0907).
  if public.fn_billing_e_servidor() is not true
     and public.fn_is_platform_admin_full() is not true
  then
    raise exception 'servidor_mcp_externo_sem_permissao' using errcode = '42501';
  end if;

  select coalesce(o.settings, '{}'::jsonb) into v_settings
    from public.organizations o
   where o.id = p_org
     for update;
  if not found then
    return 0;
  end if;

  v_settings := public.fn_settings_da_organizacao_aplicar(
    v_settings,
    array['mcp_externo'],
    case when v_registro then jsonb_build_object('endpoint', p_endpoint) else null end
  );

  update public.organizations o
     set settings                    = v_settings,
         mcp_externo_chave_encrypted = p_chave_encrypted,
         mcp_externo_chave_iv        = p_chave_iv,
         mcp_externo_chave_tag       = p_chave_tag,
         mcp_externo_chave_last4     = p_chave_last4
   where o.id = p_org;
  get diagnostics v_linhas = row_count;
  return v_linhas;
end;
$$;

comment on function public.fn_definir_servidor_mcp_externo(uuid, text, bytea, bytea, bytea, text) is
  'Grava (endpoint preenchido) ou apaga (endpoint nulo) o servidor MCP externo da organização: settings.mcp_externo = {endpoint} e as colunas mcp_externo_chave_* (já cifradas) no mesmo UPDATE, com a linha travada. Meio-estado é 22023. Devolve linhas afetadas (0 = organização inexistente). Só o servidor ou o admin de plataforma de escopo full; admin da organização e suporte somente leitura recebem 42501 (servidor_mcp_externo_sem_permissao).';

revoke execute on function public.fn_definir_servidor_mcp_externo(uuid, text, bytea, bytea, bytea, text)
  from public, anon, authenticated;
grant execute on function public.fn_definir_servidor_mcp_externo(uuid, text, bytea, bytea, bytea, text)
  to service_role;

-- ---- 2 ----
create or replace function public.fn_modelo_de_proposta_ocultar(
  p_org     uuid,
  p_slug    text,
  p_ocultar boolean
) returns integer
    language plpgsql
    volatile
    security definer
    set search_path to 'public', 'pg_temp'
as $$
declare
  v_settings jsonb;
  v_atual    jsonb;
  v_lista    jsonb;
  v_linhas   integer;
begin
  if p_org is null or p_slug is null or p_ocultar is null then
    raise exception 'setting_da_organizacao_argumento_nulo' using errcode = '22023';
  end if;
  -- Slug de modelo: texto curto, minúsculas, dígitos, `_` e `-`. Nada de `/`, `.` ou espaço.
  if p_slug !~ '^[a-z0-9][a-z0-9_-]{0,99}$' then
    raise exception 'modelo_de_proposta_slug_invalido' using errcode = '22023';
  end if;

  perform public.fn_settings_da_organizacao_exigir_permissao(p_org);

  -- A linha fica travada até o fim da transação: duas ações simultâneas se enfileiram aqui e a
  -- segunda parte da lista que a primeira acabou de gravar.
  select coalesce(o.settings, '{}'::jsonb) into v_settings
    from public.organizations o
   where o.id = p_org
     for update;
  if not found then
    return 0;
  end if;

  v_atual := v_settings #> '{proposals,modelos_ocultos}';
  -- A lista atual, só os textos, sem repetição e na ordem em que apareceram.
  select coalesce(jsonb_agg(t.e order by t.n), '[]'::jsonb) into v_lista
    from (
      select a.e, min(a.n) as n
        from jsonb_array_elements(
               case when jsonb_typeof(v_atual) = 'array' then v_atual else '[]'::jsonb end
             ) with ordinality as a(e, n)
       where jsonb_typeof(a.e) = 'string'
       group by a.e
    ) t;

  if p_ocultar then
    if not (v_lista @> jsonb_build_array(p_slug)) then
      v_lista := v_lista || jsonb_build_array(p_slug);
    end if;
  else
    v_lista := v_lista - p_slug;
  end if;

  v_settings := public.fn_settings_da_organizacao_aplicar(
    v_settings, array['proposals', 'modelos_ocultos'], v_lista);

  update public.organizations o set settings = v_settings where o.id = p_org;
  get diagnostics v_linhas = row_count;
  return v_linhas;
end;
$$;

comment on function public.fn_modelo_de_proposta_ocultar(uuid, text, boolean) is
  'Oculta (p_ocultar = true) ou mostra um modelo de proposta da plataforma: acrescenta ou tira o slug de settings.proposals.modelos_ocultos com a linha travada, sem tocar nas outras chaves. Idempotente. Slug fora de ^[a-z0-9][a-z0-9_-]{0,99}$ é 22023. Devolve linhas afetadas (0 = organização inexistente). Servidor, admin da organização ou admin de plataforma; senão 42501.';

revoke execute on function public.fn_modelo_de_proposta_ocultar(uuid, text, boolean)
  from public, anon, authenticated;
grant execute on function public.fn_modelo_de_proposta_ocultar(uuid, text, boolean)
  to service_role;

-- ---- 4 ----
create or replace function public.fn_modulo_dados_compilar(p_artifact_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
declare
  v_manifest jsonb;
  v_objeto jsonb;
  v_campo jsonb;
  v_ref jsonb;
  v_tabela text;
  v_nome text;
  v_tipo text;
  v_nulo text;
  v_alvo text;
  v_colunas text;
  v_criadas text[] := '{}';
begin
  select manifest into v_manifest from public.extension_artifacts where id = p_artifact_id;
  if v_manifest is null then
    raise exception using errcode = 'P0001', message = 'modulo_artefato_nao_encontrado';
  end if;

  for v_objeto in select value from jsonb_array_elements(v_manifest -> 'data' -> 'objetos') loop
    -- O nome é CONSTRUÍDO aqui: prefixo fixo, publicador, módulo e objeto, com `-` virando `_`.
    -- O pacote não escolhe nome de tabela; ele escolhe um slug que entra num molde.
    v_tabela := 'm_'
      || replace(v_manifest ->> 'publisher', '-', '_') || '_'
      || replace(v_manifest ->> 'name', '-', '_') || '_'
      || (v_objeto ->> 'slug');

    -- 1075: o Postgres corta identificador em 63 BYTES sem avisar. Dois módulos com o mesmo
    -- prefixo longo cairiam na MESMA tabela; recusa com o nome do problema em vez de truncar.
    -- O manifesto confere o mesmo limite antes (`lib/extensions/manifest.ts`).
    if octet_length(v_tabela) > 63 then
      raise exception using errcode = 'P0001', message = 'modulo_nome_de_tabela_longo_demais',
        detail = format('%s bytes; o limite do Postgres para nome de tabela é 63', octet_length(v_tabela));
    end if;

    v_colunas := '';
    for v_campo in select value from jsonb_array_elements(v_objeto -> 'campos') loop
      v_nome := v_campo ->> 'slug';
      v_tipo := v_campo ->> 'tipo';
      v_nulo := case when coalesce((v_campo ->> 'obrigatorio')::boolean, false) then ' not null' else '' end;

      if v_tipo = 'texto' then
        v_colunas := v_colunas || format(', %I text%s', v_nome, v_nulo);
      elsif v_tipo = 'texto_longo' then
        v_colunas := v_colunas || format(', %I text%s', v_nome, v_nulo);
      elsif v_tipo = 'inteiro' then
        v_colunas := v_colunas || format(', %I integer%s', v_nome, v_nulo);
      elsif v_tipo = 'booleano' then
        v_colunas := v_colunas || format(', %I boolean%s', v_nome, v_nulo);
      elsif v_tipo = 'data' then
        v_colunas := v_colunas || format(', %I date%s', v_nome, v_nulo);
      elsif v_tipo = 'data_hora' then
        v_colunas := v_colunas || format(', %I timestamptz%s', v_nome, v_nulo);
      elsif v_tipo = 'dinheiro' then
        -- A régua de dinheiro do projeto: inteiro de centavos + moeda ISO-4217. `numeric` solto para
        -- dinheiro é o erro que a doutrina já proíbe em toda tabela do núcleo.
        v_colunas := v_colunas || format(
          ', %I bigint%s, %I text not null default ''BRL'' check (char_length(%I) = 3)',
          v_nome || '_cents', v_nulo, v_nome || '_moeda', v_nome || '_moeda');
      else
        -- Vocabulário FECHADO. Um tipo que o host não conhece não vira coluna de palpite: recusa.
        raise exception using errcode = 'P0001', message = 'modulo_tipo_de_campo_desconhecido';
      end if;
    end loop;

    -- As referências a entidades do núcleo. A entidade vem de uma ALLOWLIST: o pacote não aponta
    -- para tabela arbitrária, e entidade que o host não conhece recusa em vez de virar palpite.
    for v_ref in select value from jsonb_array_elements(coalesce(v_objeto -> 'refs', '[]'::jsonb)) loop
      v_nome := (v_ref ->> 'slug') || '_id';
      v_nulo := case when coalesce((v_ref ->> 'obrigatorio')::boolean, false) then ' not null' else '' end;

      if v_ref ->> 'entidade' = 'contato' then
        v_alvo := 'contacts';
      else
        raise exception using errcode = 'P0001', message = 'modulo_entidade_desconhecida';
      end if;

      -- Onda 1a: só `cascata`. `anula` precisa de `on delete set null (coluna)` — anular a FK
      -- composta inteira tentaria anular `organization_id`, que é NOT NULL, e isso explodiria só na
      -- hora de apagar um contato, em produção. Entra com o seu próprio teste.
      if coalesce(v_ref ->> 'ao_apagar', 'cascata') <> 'cascata' then
        raise exception using errcode = 'P0001', message = 'modulo_acao_ao_apagar_nao_suportada';
      end if;

      v_colunas := v_colunas
        || format(', %I uuid%s', v_nome, v_nulo)
        || format(
             ', foreign key (organization_id, %I) references public.%I (organization_id, id) on delete cascade',
             v_nome, v_alvo);
    end loop;

    execute format(
      'create table if not exists public.%I (
         id uuid primary key default gen_random_uuid(),
         organization_id uuid not null references public.organizations(id) on delete cascade%s,
         created_at timestamptz not null default now(),
         updated_at timestamptz not null default now()
       )', v_tabela, v_colunas);

    -- ⚠️ A ORDEM IMPORTA, e é a da ADR-0005 D3. Toda tabela criada em `public` depois do baseline
    -- nasce com GRANT ALL para `anon` e `authenticated` (o `ALTER DEFAULT PRIVILEGES` do baseline).
    -- A revogação vem ANTES de proteger: a tabela de módulo é server-only, e toda mutação tem de
    -- passar pela rota auditada do host em vez do PostgREST.
    execute format('revoke all on public.%I from anon, authenticated', v_tabela);

    v_criadas := v_criadas || v_tabela;
  end loop;

  -- As proteções que toda tabela de organização precisa ter, na MESMA transação (ADR-0002 D5):
  -- RLS ligada, isolamento por organização e as travas da sessão de suporte.
  --
  -- 1070: só nas tabelas desta compilação, e não pela varredura global
  -- `fn_proteger_modulo_provisionado()`, que refazia as policies de suporte de TODA tabela de
  -- organização (AccessExclusiveLock em ~84 tabelas do núcleo). O que ela fazia a estas tabelas:
  --   - `fn_proteger_tabelas_de_organizacao` (última definição): onde a RLS está desligada, liga,
  --     revoga anon e cria `tenant_isolation_<t>_all` para select;
  --   - `fn_aplicar_travas_de_suporte`: tabela sem insert/update/delete de authenticated fica sem
  --     nenhuma `support_write_*`. É o caso de toda tabela daqui (o `revoke all` acima);
  --   - `fn_aplicar_trava_de_modulo_inativo`: lista fixa de módulos oficiais, não alcança `m_*`.
  foreach v_tabela in array v_criadas loop
    if not (select k.relrowsecurity from pg_class k where k.oid = format('public.%I', v_tabela)::regclass) then
      execute format('alter table public.%I enable row level security', v_tabela);
      execute format('revoke all on public.%I from anon', v_tabela);
      -- O nome da policy também vai por %I: o slug do objeto aceita hífen, e sem aspas
      -- o `create policy` dava erro de sintaxe e desfazia a instalação inteira.
      execute format('drop policy if exists %I on public.%I', 'tenant_isolation_' || v_tabela || '_all', v_tabela);
      execute format(
        'create policy %I on public.%I for select
           using (organization_id in (select * from public.fn_user_org_ids()))',
        'tenant_isolation_' || v_tabela || '_all', v_tabela);
    end if;
    if exists (select 1 from pg_policy p
                where p.polrelid = format('public.%I', v_tabela)::regclass
                  and p.polname in ('support_write_insert', 'support_write_update', 'support_write_delete')) then
      execute format('drop policy if exists support_write_insert on public.%I', v_tabela);
      execute format('drop policy if exists support_write_update on public.%I', v_tabela);
      execute format('drop policy if exists support_write_delete on public.%I', v_tabela);
    end if;
  end loop;

  -- ⚠️ O POSTGREST PRECISA SER AVISADO, e a falta disto era defeito de PRODUÇÃO — achado pelo e2e,
  -- não por leitura: a tabela nascia no banco e a rota de leitura do host (que fala por PostgREST)
  -- respondia `Could not find the table '…' in the schema cache` até o cache recarregar sozinho.
  -- Instalar um módulo e não conseguir ler o que ele guarda é instalar um módulo quebrado.
  --
  -- É o mesmo aviso que `fn_modulo_instalar` já dá no caminho de módulo oficial (ADR-0002).
  perform pg_notify('pgrst', 'reload schema');
  -- ⚠️ O RELOAD É ASSÍNCRONO, e isso é limitação conhecida desta onda, não detalhe: o PostgREST
  -- recarrega quando RECEBE o aviso, fora desta transação. Existe portanto uma janela de alguns
  -- segundos, logo depois de instalar, em que a tabela já existe no banco e a API ainda responde
  -- `Could not find the table … in the schema cache` — medido no e2e, que precisou esperar por ela.
  --
  -- O que isso significa para quem usa: o painel do módulo na ficha do contato pode aparecer com a
  -- mensagem de "não foi possível carregar" por alguns segundos depois da instalação, e carregar
  -- normalmente ao recarregar a página. A ficha do núcleo não é afetada (nn.1).
  --
  -- O que NÃO foi feito, e fica declarado: a tela não distingue "ainda preparando" de "falhou". Um
  -- estado próprio para a janela é trabalho da onda seguinte, e exige saber quando o reload terminou
  -- — o `pg_notify` não dá retorno.

  return jsonb_build_object('tabelas', to_jsonb(v_criadas));
end $f$;

-- Função nova em `public` nasce exposta por DUAS origens, e as duas são revogadas: o grant a PUBLIC
-- que o Postgres dá a qualquer função, e o grant a `anon` do `ALTER DEFAULT PRIVILEGES` do baseline.
revoke execute on function public.fn_modulo_dados_compilar(uuid) from public, anon;
revoke execute on function public.fn_modulo_dados_compilar(uuid) from authenticated;
grant execute on function public.fn_modulo_dados_compilar(uuid) to service_role;

-- ---- 3: default ACL ----
-- REFERENCES e TRIGGER saem do default ACL de tabelas de `anon` e `authenticated` (o TRUNCATE já saiu
-- na 0910). Nenhum uso legítimo: toda FK e todo gatilho deste produto são criados pelo dono. Mesmo
-- padrão da 0910: o papel `postgres` direto; `supabase_admin` só se existir e se der (42501 avisa).
alter default privileges for role postgres in schema public
  revoke references, trigger on tables from anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_admin') then
    begin
      execute 'alter default privileges for role supabase_admin in schema public revoke references, trigger on tables from anon, authenticated';
    exception
      when insufficient_privilege then
        raise warning '1075: sem privilégio para alterar o default de supabase_admin (42501); revogar REFERENCES e TRIGGER do default desse papel fica com quem administra o projeto Supabase.';
    end;
  end if;
end
$$;

-- ---- 3: tabelas existentes ----
-- Toda tabela de `public` (comum e particionada; também view, view materializada e tabela externa, que
-- recebem o mesmo default ACL e onde os três não têm uso) perde REFERENCES, TRIGGER e TRUNCATE de `anon` e
-- `authenticated`. SELECT/INSERT/UPDATE/DELETE não mudam. Só toca tabela que ainda tem algum dos três:
-- reaplicar é no-op. Um bloco só: o `update.sh` roda sem transação única.
do $$
declare
  r record;
begin
  -- Como a varredura da 1008: trava curta e uma subtransação por objeto. O que o papel atual não
  -- pode alterar, ou está travado, fica com aviso e não derruba os outros. Objeto de extensão fica fora.
  -- No `update.sh` este bloco trabalha de verdade a cada rodada: os `GRANT ALL` do corpo do dump
  -- devolvem os três privilégios e ele os tira de novo.
  perform set_config('lock_timeout', '3s', true);
  for r in
    select c.oid::regclass as tabela
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and not exists (
         select 1 from pg_depend d
          where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e'
       )
       and exists (
         select 1
           from aclexplode(c.relacl) a
          where a.grantee in ('anon'::regrole, 'authenticated'::regrole)
            and a.privilege_type in ('REFERENCES', 'TRIGGER', 'TRUNCATE')
       )
  loop
    begin
      execute format('revoke references, trigger, truncate on table %s from anon, authenticated', r.tabela);
    exception when insufficient_privilege or lock_not_available then
      raise warning '1075: % ficou com references/trigger/truncate para anon ou authenticated (%)', r.tabela, sqlerrm;
    end;
  end loop;
end
$$;

notify pgrst, 'reload schema';
