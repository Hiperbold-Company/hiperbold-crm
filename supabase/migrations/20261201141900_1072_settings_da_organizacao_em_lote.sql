-- manifest: **Várias chaves de `organizations.settings` num UPDATE só, e o servidor MCP externo sem regravar o settings inteiro (D-132).** `fn_atualizar_settings_da_organizacao_em_lote(p_org, p_pares)` aplica todos os pares {caminho, valor} sobre a linha travada num único UPDATE: um par inválido desfaz os outros. `fn_definir_servidor_mcp_externo` grava o bolso `settings.mcp_externo` e as colunas `mcp_externo_chave_*` juntos, sem tocar nas outras chaves. As regras de caminho e de permissão saem para dois núcleos comuns, que a função de uma chave (0936) também passa a usar. Prova em `tests/invariants/settings-da-organizacao-em-lote.test.ts`.
-- 1072 — Settings da organização em lote, e o servidor MCP externo pelo banco.
--
-- A 0936 deu a `fn_atualizar_setting_da_organizacao`, que grava UMA chave. Três escritores gravam
-- mais de uma folha de uma vez (a identidade da Meta: Página e WABA; Propostas: até cinco campos;
-- cliente pela venda: a opção e a janela de pós-venda). Chamar a função de uma chave várias vezes
-- tira a atomicidade: uma falha no meio deixa metade gravada (a Página nova com a WABA antiga).
--
-- 1. Núcleos comuns, para as regras não divergirem entre as funções:
--    * `fn_settings_da_organizacao_aplicar(settings, caminho, valor)`: pura. Valida o caminho (1 a 4
--      níveis, sem item nulo ou vazio; 22023), cria os pais que faltam, recusa atravessar valor que
--      não é objeto (22023) e devolve o jsonb novo; valor nulo (SQL ou jsonb) remove a folha;
--    * `fn_settings_da_organizacao_exigir_permissao(org)`: servidor (`fn_billing_e_servidor`), admin
--      da própria organização ou admin de plataforma; senão 42501.
-- 2. `fn_atualizar_setting_da_organizacao` (mesma assinatura, mesmas mensagens e códigos da 0936)
--    passa a chamar os dois núcleos.
-- 3. `fn_atualizar_settings_da_organizacao_em_lote(p_org, p_pares)`: `p_pares` é um array jsonb de
--    1 a 32 objetos `{"caminho": [...], "valor": ...}`. Todos os caminhos são validados antes da
--    permissão e da trava; os pares são aplicados em ordem sobre a linha travada e gravados num
--    único UPDATE. Qualquer par inválido levanta exceção e nada é gravado. Devolve as linhas
--    afetadas (0 = a organização não existe), como a de uma chave.
-- 4. `fn_definir_servidor_mcp_externo(p_org, p_endpoint, p_chave_encrypted, p_chave_iv, p_chave_tag,
--    p_chave_last4)`: o bolso é FIXO (`mcp_externo`). Endpoint preenchido exige as três partes da
--    chave cifrada; endpoint nulo exige as quatro colunas nulas (apagar). Meio-estado (endpoint sem
--    chave ou chave sem endpoint) é recusado com 22023: um endereço novo com a chave de outro ERP
--    não é gravável. O bolso vira `{"endpoint": ...}` e as colunas são gravadas no MESMO UPDATE.
--    A chave chega já cifrada pelo servidor da aplicação; a função nunca vê o segredo em claro.
-- Todas: `security definer` só onde grava, `search_path = public, pg_temp`, EXECUTE revogado de
-- public, anon e authenticated, e concedido só a service_role.
-- Reaplicável com o app no ar: `create or replace` e grants idempotentes.
-- Cria função: entra ANTES da VARREDURA anon.

create or replace function public.fn_settings_da_organizacao_aplicar(
  p_settings jsonb,
  p_caminho  text[],
  p_valor    jsonb
) returns jsonb
    language plpgsql
    immutable
    set search_path to 'public', 'pg_temp'
as $$
declare
  v_settings jsonb := coalesce(p_settings, '{}'::jsonb);
  v_nivel    integer;
  v_pai      jsonb;
begin
  if p_caminho is null
     or coalesce(array_length(p_caminho, 1), 0) not between 1 and 4
     or exists (select 1 from unnest(p_caminho) as c(k) where c.k is null or btrim(c.k) = '')
  then
    raise exception 'setting_da_organizacao_caminho_invalido' using errcode = '22023';
  end if;

  if p_valor is null or jsonb_typeof(p_valor) = 'null' then
    return v_settings #- p_caminho;
  end if;

  -- jsonb_set só cria a ÚLTIMA chave; os pais que faltam são criados aqui.
  for v_nivel in 1 .. array_length(p_caminho, 1) - 1 loop
    v_pai := v_settings #> p_caminho[1:v_nivel];
    if v_pai is null or jsonb_typeof(v_pai) = 'null' then
      v_settings := jsonb_set(v_settings, p_caminho[1:v_nivel], '{}'::jsonb, true);
    elsif jsonb_typeof(v_pai) <> 'object' then
      raise exception 'setting_da_organizacao_caminho_atravessa_valor_que_nao_e_objeto'
        using errcode = '22023';
    end if;
  end loop;
  return jsonb_set(v_settings, p_caminho, p_valor, true);
end;
$$;

comment on function public.fn_settings_da_organizacao_aplicar(jsonb, text[], jsonb) is
  'Núcleo puro das funções de settings da organização: valida o caminho (1 a 4 níveis, sem item vazio), cria os pais que faltam e troca a folha; valor nulo remove. Não grava nada.';

revoke execute on function public.fn_settings_da_organizacao_aplicar(jsonb, text[], jsonb)
  from public, anon, authenticated;
grant execute on function public.fn_settings_da_organizacao_aplicar(jsonb, text[], jsonb)
  to service_role;

create or replace function public.fn_settings_da_organizacao_exigir_permissao(p_org uuid)
returns void
    language plpgsql
    stable
    set search_path to 'public', 'pg_temp'
as $$
begin
  if not public.fn_billing_e_servidor()
     and not public.fn_role_at_least(p_org, 'admin')
     and not public.fn_is_platform_admin()
  then
    raise exception 'setting_da_organizacao_sem_permissao' using errcode = '42501';
  end if;
end;
$$;

comment on function public.fn_settings_da_organizacao_exigir_permissao(uuid) is
  'Núcleo de permissão das funções de settings da organização: servidor, admin da organização ou admin de plataforma; senão 42501.';

revoke execute on function public.fn_settings_da_organizacao_exigir_permissao(uuid)
  from public, anon, authenticated;
grant execute on function public.fn_settings_da_organizacao_exigir_permissao(uuid)
  to service_role;

create or replace function public.fn_atualizar_setting_da_organizacao(
  p_org     uuid,
  p_caminho text[],
  p_valor   jsonb
) returns integer
    language plpgsql
    volatile
    security definer
    set search_path to 'public', 'pg_temp'
as $$
declare
  v_settings jsonb;
  v_linhas   integer;
begin
  if p_org is null or p_caminho is null then
    raise exception 'setting_da_organizacao_argumento_nulo' using errcode = '22023';
  end if;
  -- Valida o caminho antes da permissão e da trava (mesma ordem da 0936).
  perform public.fn_settings_da_organizacao_aplicar('{}'::jsonb, p_caminho, null);
  perform public.fn_settings_da_organizacao_exigir_permissao(p_org);

  -- A linha fica travada até o fim da transação: dois escritores de chaves diferentes se enfileiram
  -- aqui e cada um parte do estado que o outro acabou de gravar.
  select coalesce(o.settings, '{}'::jsonb) into v_settings
    from public.organizations o
   where o.id = p_org
     for update;
  if not found then
    return 0;
  end if;

  v_settings := public.fn_settings_da_organizacao_aplicar(v_settings, p_caminho, p_valor);

  update public.organizations o set settings = v_settings where o.id = p_org;
  get diagnostics v_linhas = row_count;
  return v_linhas;
end;
$$;

comment on function public.fn_atualizar_setting_da_organizacao(uuid, text[], jsonb) is
  'Grava UMA chave (ou caminho aninhado) de organizations.settings com a linha travada e jsonb_set, sem tocar nas demais. valor nulo remove a chave. Devolve linhas afetadas (0 = organização inexistente). Servidor, admin da organização ou admin de plataforma; senão 42501.';

revoke execute on function public.fn_atualizar_setting_da_organizacao(uuid, text[], jsonb)
  from public, anon, authenticated;
grant execute on function public.fn_atualizar_setting_da_organizacao(uuid, text[], jsonb)
  to service_role;

create or replace function public.fn_atualizar_settings_da_organizacao_em_lote(
  p_org   uuid,
  p_pares jsonb
) returns integer
    language plpgsql
    volatile
    security definer
    set search_path to 'public', 'pg_temp'
as $$
declare
  v_settings jsonb;
  v_par      jsonb;
  v_caminho  text[];
  v_linhas   integer;
begin
  if p_org is null or p_pares is null then
    raise exception 'setting_da_organizacao_argumento_nulo' using errcode = '22023';
  end if;
  if jsonb_typeof(p_pares) <> 'array' or jsonb_array_length(p_pares) not between 1 and 32 then
    raise exception 'setting_da_organizacao_pares_invalidos' using errcode = '22023';
  end if;

  -- Forma de cada par e caminho válido, ANTES da permissão e da trava.
  for v_par in select e from jsonb_array_elements(p_pares) as a(e) loop
    if jsonb_typeof(v_par) <> 'object'
       or not (v_par ? 'caminho') or not (v_par ? 'valor')
       or jsonb_typeof(v_par -> 'caminho') <> 'array'
       or exists (select 1 from jsonb_array_elements(v_par -> 'caminho') as c(k) where jsonb_typeof(c.k) <> 'string')
    then
      raise exception 'setting_da_organizacao_pares_invalidos' using errcode = '22023';
    end if;
    v_caminho := array(select jsonb_array_elements_text(v_par -> 'caminho'));
    perform public.fn_settings_da_organizacao_aplicar('{}'::jsonb, v_caminho, null);
  end loop;

  perform public.fn_settings_da_organizacao_exigir_permissao(p_org);

  select coalesce(o.settings, '{}'::jsonb) into v_settings
    from public.organizations o
   where o.id = p_org
     for update;
  if not found then
    return 0;
  end if;

  -- Em ordem, sobre o estado já acumulado: o mesmo resultado de chamar a de uma chave par a par,
  -- mas numa gravação só.
  for v_par in select e from jsonb_array_elements(p_pares) with ordinality as a(e, n) order by n loop
    v_caminho := array(select jsonb_array_elements_text(v_par -> 'caminho'));
    v_settings := public.fn_settings_da_organizacao_aplicar(v_settings, v_caminho, v_par -> 'valor');
  end loop;

  update public.organizations o set settings = v_settings where o.id = p_org;
  get diagnostics v_linhas = row_count;
  return v_linhas;
end;
$$;

comment on function public.fn_atualizar_settings_da_organizacao_em_lote(uuid, jsonb) is
  'Grava várias chaves de organizations.settings num único UPDATE com a linha travada: p_pares é um array de 1 a 32 objetos {caminho, valor}. Um par inválido desfaz todos. valor nulo remove a chave. Devolve linhas afetadas (0 = organização inexistente). Servidor, admin da organização ou admin de plataforma; senão 42501.';

revoke execute on function public.fn_atualizar_settings_da_organizacao_em_lote(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.fn_atualizar_settings_da_organizacao_em_lote(uuid, jsonb)
  to service_role;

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

  perform public.fn_settings_da_organizacao_exigir_permissao(p_org);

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
  'Grava (endpoint preenchido) ou apaga (endpoint nulo) o servidor MCP externo da organização: settings.mcp_externo = {endpoint} e as colunas mcp_externo_chave_* (já cifradas) no mesmo UPDATE, com a linha travada. Meio-estado é 22023. Devolve linhas afetadas (0 = organização inexistente). Servidor, admin da organização ou admin de plataforma; senão 42501.';

revoke execute on function public.fn_definir_servidor_mcp_externo(uuid, text, bytea, bytea, bytea, text)
  from public, anon, authenticated;
grant execute on function public.fn_definir_servidor_mcp_externo(uuid, text, bytea, bytea, bytea, text)
  to service_role;
