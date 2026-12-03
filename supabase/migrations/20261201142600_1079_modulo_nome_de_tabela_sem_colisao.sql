-- manifest: `fn_modulo_dados_compilar` recusa (`modulo_nome_de_tabela_em_uso`) o objeto cuja tabela já pertence a OUTRO módulo: `acme` + `crm-vendas` e `acme-crm` + `vendas` geravam o mesmo `m_acme_crm_vendas_<objeto>`, e o `create table if not exists` do segundo reaproveitava a tabela do primeiro. O dono é o módulo (publisher + name) registrado em `extension_artifacts`; a regra do nome não muda, para não renomear tabela instalada. Prova em `tests/invariants/modulo-nome-de-tabela-sem-colisao.test.ts`.
-- 1079 — Nome de tabela de módulo sem colisão entre módulos.
--
-- `fn_modulo_dados_compilar` (base: a ÚLTIMA definição, 1075). Só acrescenta, depois da recusa dos 63
-- bytes e antes do `create table if not exists`: trava por nome de tabela e recusa quando outro módulo
-- (publisher + name diferentes) já tem artefato que declara o mesmo nome. O resto do corpo, o
-- `search_path` e os grants não mudam.
--
-- Por que não mudar a regra do nome (separador que o slug não aceita, ou sufixo de hash): renomearia a
-- tabela de todo módulo já instalado, com os dados do cliente dentro.
--
-- No baseline: apêndice idêntico, antes da VARREDURA anon.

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
  v_dono text;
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

    -- 1079: o `_` é ao mesmo tempo o separador e o `-` trocado, então `acme` + `crm-vendas` e
    -- `acme-crm` + `vendas` geram o MESMO nome, e o `create table if not exists` abaixo entregaria a
    -- tabela de um módulo ao outro. O dono de uma tabela é o MÓDULO (publisher + name, nunca o
    -- artefato: cada versão é um artefato novo, e o upgrade e o desfazer recompilam o mesmo nome).
    -- O registro é `extension_artifacts`, imutável e nunca apagado: recusa se outro módulo já tem
    -- artefato que declara este nome. Artefato recusado aqui não fica, porque a compilação roda na
    -- MESMA transação da instalação. A trava por nome serializa duas instalações simultâneas: a
    -- segunda só confere depois que a primeira termina, e então enxerga o artefato dela.
    perform pg_advisory_xact_lock(hashtextextended('fn_modulo_dados_compilar:' || v_tabela, 0));
    v_dono := null;
    select (a.manifest ->> 'publisher') || '/' || (a.manifest ->> 'name') into v_dono
      from public.extension_artifacts a
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(a.manifest -> 'data' -> 'objetos') = 'array'
             then a.manifest -> 'data' -> 'objetos' else '[]'::jsonb end) o(value)
     where (a.manifest ->> 'publisher', a.manifest ->> 'name')
             is distinct from (v_manifest ->> 'publisher', v_manifest ->> 'name')
       and 'm_'
           || replace(a.manifest ->> 'publisher', '-', '_') || '_'
           || replace(a.manifest ->> 'name', '-', '_') || '_'
           || (o.value ->> 'slug') = v_tabela
     order by a.created_at, a.id
     limit 1;
    if v_dono is not null then
      raise exception using errcode = 'P0001', message = 'modulo_nome_de_tabela_em_uso',
        detail = format('a tabela %s já pertence ao módulo %s', v_tabela, v_dono),
        hint = 'Troque o publisher, o name ou o slug do objeto: o nome da tabela é m_<publisher>_<name>_<objeto>, com - virando _.';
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
