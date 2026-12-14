-- manifest: a franquia de tokens cobre o custo real: o débito da carteira da chave da instalação é o maior entre os tokens ponderados e ceil(cost_cents * 10.000) (1.000.000 de tokens por US$ 1), com custo estimado (llm_calls.custo_estimado_cents) para modelo sem preço
--
-- ---- a franquia de tokens cobre o custo real da chamada (migration 1245, fork Hiperbold) ----
-- Decisão do dono (09/12/2026): na chave da instalação, cada chamada desconta da carteira o MAIOR
-- entre (a) os tokens ponderados de sempre (fn_billing_ponderado_da_chamada, inalterada) e (b) o
-- custo real da chamada a 1.000.000 de tokens por US$ 1: ceil(cost_cents * 10.000). Assim N tokens
-- de franquia nunca custam mais que N / 1.000.000 dólares (3 milhões, no máximo US$ 3). O peso por
-- propósito multiplica as duas partes (propósito isento, peso 0, segue isento).
--
-- Custo desconhecido: o motor grava em llm_calls.custo_estimado_cents o custo do modelo mais caro
-- da lista liberada (lib/agent-engine/edge/llm/custo-conservador.ts); cost_cents segue nulo, e o
-- débito usa o estimado só quando o real falta. Espelho em TypeScript: lib/billing/tokens/franquia.ts
-- (paridade em tests/unit/franquia-cobre-o-custo.test.ts).
--
-- No banco, e não no TypeScript antes do débito: o débito já roda no gatilho de llm_calls, sob a
-- trava por organização e com a idempotência por chamada (livro-caixa). Calcular ali alcança toda
-- linha de llm_calls, de qualquer um dos pontos que a gravam, e não abre corrida entre "calcular"
-- e "debitar".
--
-- Funções novas, nenhuma assinatura existente mudou: acrescentar argumento com default a uma função
-- que o baseline recria antes deste bloco criaria uma sobrecarga ambígua no update.sh.

-- 1. O custo estimado de uma chamada sem preço (só a carteira o lê).
alter table public.llm_calls add column if not exists custo_estimado_cents numeric;

comment on column public.llm_calls.custo_estimado_cents is
  '1245: custo conservador, em centavos de dólar, de uma chamada da chave da instalação cujo modelo não tem preço (o do modelo mais caro da lista liberada). Só a carteira o lê, e só quando cost_cents é nulo. Nunca é custo real.';

-- 2. A marca de início: chamada anterior à regra nunca é recobrada pelo custo (o conferidor alcança
-- até 35 dias de chamada pendente). O default now() grava, na linha que já existe, o instante em que
-- a coluna nasceu; reaplicar não muda nada.
alter table public.billing_settings
  add column if not exists debito_pelo_custo_desde timestamptz default now();

comment on column public.billing_settings.debito_pelo_custo_desde is
  '1245: a partir de quando o débito da carteira é o maior entre os tokens ponderados e o custo real em tokens (fn_billing_debito_da_chamada). Chamada anterior: só os ponderados. Nulo: a regra não se aplica.';

-- 3. A constante da franquia: tokens por US$ 1. Lugar único no banco.
create or replace function public.fn_billing_tokens_da_franquia_por_usd()
returns int
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select 1000000
$$;

comment on function public.fn_billing_tokens_da_franquia_por_usd() is
  '1245: tokens da franquia que valem US$ 1 de custo real. Espelho de TOKENS_DA_FRANQUIA_POR_USD (lib/billing/tokens/franquia.ts).';

revoke execute on function public.fn_billing_tokens_da_franquia_por_usd() from public, anon, authenticated;
grant execute on function public.fn_billing_tokens_da_franquia_por_usd() to service_role;

-- 4. O débito de uma chamada: greatest(ponderado, ceil(custo * tokens por dólar * peso)). Custo nulo
-- ou não positivo vale 0 na parte (b). p_peso_proposito tem default 100.
create or replace function public.fn_billing_debito_da_chamada(
  p_ponderado bigint,
  p_cost_cents numeric,
  p_peso_proposito int default 100
)
returns bigint
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select greatest(
    coalesce(p_ponderado, 0),
    case
      when p_cost_cents is null or p_cost_cents <= 0 then 0
      else ceil(
        p_cost_cents * public.fn_billing_tokens_da_franquia_por_usd()::numeric / 100
        * coalesce(p_peso_proposito, 100)::numeric / 100
      )::bigint
    end
  )
$$;

comment on function public.fn_billing_debito_da_chamada(bigint, numeric, int) is
  '1245: débito da carteira de uma chamada da chave da instalação: o maior entre os tokens ponderados e ceil(cost_cents * fn_billing_tokens_da_franquia_por_usd() / 100 * peso_proposito / 100). Régua única de fn_billing_debitar_chamada e fn_billing_debitos_pendentes.';

revoke execute on function public.fn_billing_debito_da_chamada(bigint, numeric, int) from public, anon, authenticated;
grant execute on function public.fn_billing_debito_da_chamada(bigint, numeric, int) to service_role;

-- 5. O débito, com a regra nova. Corpo copiado da última definição (1025); mudam as colunas lidas a
-- mais (cost_cents já era lida; custo_estimado_cents) e a marca, e o ponderado passa por
-- fn_billing_debito_da_chamada.
create or replace function public.fn_billing_debitar_chamada(p_llm_call_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_chamada record;
  v_settings record;
  v_peso_proposito int;
  v_ponderado bigint;
  v_ciclo date;
  v_dia date;
  v_restante bigint;
  v_disponivel_fonte bigint;
  v_teto_efetivo bigint;
  v_debito_plano bigint := 0;
  v_debito_adicional bigint := 0;
  v_debito_avulso bigint := 0;
  v_linhas int;
  v_entrou boolean := false;
begin
  select c.organization_id, c.created_at, c.legacy_invocation_id, c.origem_da_chave,
         c.purpose, c.agent_id, c.contact_id, c.input_tokens, c.output_tokens,
         c.cache_read_tokens, c.cost_cents, c.status, c.audio_seconds, c.custo_estimado_cents
    into v_chamada
    from public.llm_calls c
    where c.id = p_llm_call_id;

  if not found then
    return false;
  end if;

  -- Decisão 5: histórico copiado nunca debita.
  if v_chamada.legacy_invocation_id is not null then
    return false;
  end if;

  -- Decisão 3/N17: só a chave da instalação passa pela carteira. Nulo
  -- (ponto do código que ainda não grava a origem) e credencial_da_organizacao
  -- (BYOK, o cliente já paga direto) saem sem debitar.
  if v_chamada.origem_da_chave is distinct from 'chave_da_instalacao' then
    return false;
  end if;

  select carteira_desde, peso_cache_leitura_pct, pesos_por_proposito, debito_pelo_custo_desde
    into v_settings
    from public.billing_settings
    where id = 1;

  -- Decisão 5: marca de início. Sem isso a primeira noite do conferidor
  -- (Tarefa 8) cobraria de uma vez todo o histórico anterior à carteira.
  if v_chamada.created_at < v_settings.carteira_desde then
    return false;
  end if;

  v_peso_proposito := coalesce((v_settings.pesos_por_proposito ->> v_chamada.purpose)::int, 100);

  -- 1025: a transcrição de áudio pondera pela DURAÇÃO (6.000 tokens por
  -- minuto); o resto, pelos tokens. Uma régua só, a mesma do conferidor
  -- (fn_billing_debitos_pendentes): fn_billing_ponderado_da_chamada.
  v_ponderado := public.fn_billing_ponderado_da_chamada(
    v_chamada.purpose,
    v_chamada.status,
    v_chamada.audio_seconds,
    v_chamada.input_tokens,
    v_chamada.output_tokens,
    v_chamada.cache_read_tokens,
    v_settings.peso_cache_leitura_pct,
    v_peso_proposito
  );

  -- 1245: o débito é o maior entre o ponderado e o custo real em tokens da franquia (1.000.000 por
  -- US$ 1). Sem custo real, o estimado (modelo mais caro da lista liberada). Só para chamada feita
  -- depois da marca debito_pelo_custo_desde: o conferidor não recobra o passado pela regra nova.
  if v_settings.debito_pelo_custo_desde is not null and v_chamada.created_at >= v_settings.debito_pelo_custo_desde then
    v_ponderado := public.fn_billing_debito_da_chamada(
      v_ponderado,
      coalesce(v_chamada.cost_cents, v_chamada.custo_estimado_cents),
      v_peso_proposito
    );
  end if;

  -- Decisão 1: ponderado zero não gera linha nenhuma.
  if v_ponderado = 0 then
    return false;
  end if;

  -- Decisão 4: ciclo e dia SEMPRE do momento da CHAMADA, nunca de now().
  v_ciclo := public.fn_billing_ciclo_de(v_chamada.created_at);
  v_dia := (v_chamada.created_at at time zone 'America/Sao_Paulo')::date;

  -- Decisão 10/11: trava SEM espera, por organização. Se outra sessão já
  -- segura, sai já (o conferidor da Tarefa 8 pega depois); nunca atrasa
  -- quem inseriu a chamada.
  if not pg_try_advisory_xact_lock(hashtextextended('billing_tokens:' || v_chamada.organization_id::text, 0)) then
    return false;
  end if;

  -- M1 (auditoria de segurança, 23/09/2026): idempotência de verdade, logo
  -- depois de pegar a trava. As chaves 'consumo:<id>:<fonte>' só travam
  -- reenvio da MESMA fonte; se entre duas execuções desta função um crédito
  -- avulso mudar a divisão entre fontes (decisão 6), a segunda execução
  -- gravava uma linha de fonte NOVA para a MESMA chamada, debitando duas
  -- vezes o total (30.000 viravam 31.000, medido). Uma chamada já debitada
  -- (QUALQUER linha 'consumo:%' dela no livro-caixa) nunca é debitada de
  -- novo, ponto final.
  if exists (
    select 1 from public.billing_token_ledger
    where organization_id = v_chamada.organization_id and llm_call_id = p_llm_call_id
  ) then
    return false;
  end if;

  -- Já sob a trava: garante a concessão do ciclo DA CHAMADA (fn_billing_
  -- garantir_concessoes não faz nada sozinha se esse ciclo já fechou).
  perform public.fn_billing_garantir_concessoes(v_chamada.organization_id, v_ciclo);

  -- Item 4 da revisão (23/09/2026): Ilimitado (teto efetivo nulo) não pode
  -- consumir adicional nem avulso, mesmo que a organização tenha saldo de
  -- sobra nessas duas fontes (por exemplo, um pacote avulso comprado antes
  -- de virar Ilimitado): o ponderado inteiro cai direto em plano, sem
  -- fatiar. Sem este desvio, uma organização Ilimitada com avulso sobrando
  -- via aquele saldo escoar antes de "sem limite" fazer sentido de verdade.
  v_teto_efetivo := (public.fn_billing_limites_efetivos(v_chamada.organization_id) ->> 'tokens_ia_mes')::bigint;

  if v_teto_efetivo is null then
    v_debito_plano := v_ponderado;
  else
    -- Decisão 6: divide pelas fontes, nesta ordem, pelo saldo (creditado -
    -- consumido) de cada uma. sum() garante uma linha sempre (mesmo sem
    -- wallet ainda criada, vira 0 pelo coalesce) em vez de "select" simples,
    -- que sobre zero linhas deixaria a variável com o valor da fonte anterior.
    select coalesce(sum(creditado - consumido), 0) into v_disponivel_fonte
      from public.billing_token_wallets
      where organization_id = v_chamada.organization_id and fonte = 'plano' and ciclo = v_ciclo;
    v_restante := v_ponderado;
    v_debito_plano := least(v_restante, greatest(v_disponivel_fonte, 0));
    v_restante := v_restante - v_debito_plano;

    select coalesce(sum(creditado - consumido), 0) into v_disponivel_fonte
      from public.billing_token_wallets
      where organization_id = v_chamada.organization_id and fonte = 'adicional' and ciclo = v_ciclo;
    v_debito_adicional := least(v_restante, greatest(v_disponivel_fonte, 0));
    v_restante := v_restante - v_debito_adicional;

    select coalesce(sum(creditado - consumido), 0) into v_disponivel_fonte
      from public.billing_token_wallets
      where organization_id = v_chamada.organization_id and fonte = 'avulso' and ciclo is null;
    v_debito_avulso := least(v_restante, greatest(v_disponivel_fonte, 0));
    v_restante := v_restante - v_debito_avulso;

    -- O que sobra depois de zerar as três vai SOMADO na linha de plano
    -- (decisão 6): nunca uma quarta linha, nunca duas linhas de plano na
    -- mesma chamada. É o caso que atravessa o fim do saldo.
    v_debito_plano := v_debito_plano + v_restante;
  end if;

  if v_debito_plano > 0 then
    -- A1 (auditoria de segurança, item 2, defesa em profundidade): grava o
    -- ciclo DA CHAMADA também na linha de CONSUMO, não só na de concessão
    -- (que já carrega o ciclo na chave). fn_billing_conferir_carteira (Parte
    -- 4, abaixo) passa a recalcular consumido por esta coluna, sem depender
    -- de llm_calls continuar viva nem gravável por ninguém além de
    -- service_role.
    insert into public.billing_token_ledger (organization_id, fonte, tokens, chave, llm_call_id, ciclo)
    values (v_chamada.organization_id, 'plano', -v_debito_plano, 'consumo:' || p_llm_call_id::text || ':plano', p_llm_call_id, v_ciclo)
    on conflict (organization_id, chave) do nothing;

    get diagnostics v_linhas = row_count;
    if v_linhas > 0 then
      v_entrou := true;
      insert into public.billing_token_wallets (organization_id, fonte, ciclo, creditado, consumido)
      values (v_chamada.organization_id, 'plano', v_ciclo, 0, v_debito_plano)
      on conflict (organization_id, fonte, ciclo) do update
        set consumido = public.billing_token_wallets.consumido + excluded.consumido,
            updated_at = now();
    end if;
  end if;

  if v_debito_adicional > 0 then
    -- A1, item 2 (defesa em profundidade): mesmo racional do bloco de plano,
    -- acima.
    insert into public.billing_token_ledger (organization_id, fonte, tokens, chave, llm_call_id, ciclo)
    values (v_chamada.organization_id, 'adicional', -v_debito_adicional, 'consumo:' || p_llm_call_id::text || ':adicional', p_llm_call_id, v_ciclo)
    on conflict (organization_id, chave) do nothing;

    get diagnostics v_linhas = row_count;
    if v_linhas > 0 then
      v_entrou := true;
      insert into public.billing_token_wallets (organization_id, fonte, ciclo, creditado, consumido)
      values (v_chamada.organization_id, 'adicional', v_ciclo, 0, v_debito_adicional)
      on conflict (organization_id, fonte, ciclo) do update
        set consumido = public.billing_token_wallets.consumido + excluded.consumido,
            updated_at = now();
    end if;
  end if;

  if v_debito_avulso > 0 then
    -- A1, item 2 (defesa em profundidade): a linha de consumo também grava
    -- o ciclo da chamada, informativo (a carteira avulso não usa ciclo,
    -- decisão 6/N13: fn_billing_conferir_carteira, abaixo, ignora esta
    -- coluna para a fonte avulso e soma a fonte inteira, como já fazia).
    insert into public.billing_token_ledger (organization_id, fonte, tokens, chave, llm_call_id, ciclo)
    values (v_chamada.organization_id, 'avulso', -v_debito_avulso, 'consumo:' || p_llm_call_id::text || ':avulso', p_llm_call_id, v_ciclo)
    on conflict (organization_id, chave) do nothing;

    get diagnostics v_linhas = row_count;
    if v_linhas > 0 then
      v_entrou := true;
      insert into public.billing_token_wallets (organization_id, fonte, ciclo, creditado, consumido)
      values (v_chamada.organization_id, 'avulso', null, 0, v_debito_avulso)
      on conflict (organization_id, fonte, ciclo) do update
        set consumido = public.billing_token_wallets.consumido + excluded.consumido,
            updated_at = now();
    end if;
  end if;

  -- Decisão 13: o agregado só muda quando ALGUMA linha de consumo entrou de
  -- fato, uma vez por chamada, com o ponderado TOTAL (não fatiado por fonte)
  -- e os brutos crus da chamada.
  if v_entrou then
    insert into public.billing_token_consumo_diario (
      organization_id, dia, agent_id, contact_id, purpose,
      tokens_ponderados, tokens_entrada, tokens_saida, tokens_cache_lido,
      chamadas, cost_cents_conhecido, chamadas_custo_nulo
    )
    values (
      v_chamada.organization_id, v_dia, v_chamada.agent_id, v_chamada.contact_id, v_chamada.purpose,
      v_ponderado, v_chamada.input_tokens, v_chamada.output_tokens, v_chamada.cache_read_tokens,
      1, coalesce(v_chamada.cost_cents, 0), case when v_chamada.cost_cents is null then 1 else 0 end
    )
    on conflict (organization_id, dia, agent_id, contact_id, purpose) do update
      set tokens_ponderados = public.billing_token_consumo_diario.tokens_ponderados + excluded.tokens_ponderados,
          tokens_entrada = public.billing_token_consumo_diario.tokens_entrada + excluded.tokens_entrada,
          tokens_saida = public.billing_token_consumo_diario.tokens_saida + excluded.tokens_saida,
          tokens_cache_lido = public.billing_token_consumo_diario.tokens_cache_lido + excluded.tokens_cache_lido,
          chamadas = public.billing_token_consumo_diario.chamadas + excluded.chamadas,
          cost_cents_conhecido = public.billing_token_consumo_diario.cost_cents_conhecido + excluded.cost_cents_conhecido,
          chamadas_custo_nulo = public.billing_token_consumo_diario.chamadas_custo_nulo + excluded.chamadas_custo_nulo,
          updated_at = now();
  end if;

  -- Tarefa 2b (decisões 14 e 15): avisos de limiar (50/80/100%) e travas de
  -- segurança por organização e por conversa, só quando ALGUMA linha de
  -- consumo entrou de fato E o ciclo DA CHAMADA é o ciclo ATUAL: débito
  -- tardio de um ciclo já fechado (o conferidor da Tarefa 8) nunca avisa.
  -- Já dentro da MESMA advisory lock da organização que este débito segura
  -- (item 10, acima); fn_billing_avisar_carteira (Parte 3, fim deste
  -- arquivo) nunca lança (captura o próprio erro), então uma falha ali nunca
  -- derruba este débito.
  if v_entrou and v_ciclo = public.fn_billing_ciclo_de(now()) then
    perform public.fn_billing_avisar_carteira(v_chamada.organization_id, v_ciclo, v_dia, v_chamada.contact_id);
  end if;

  return v_entrou;
end;
$$;

revoke execute on function public.fn_billing_debitar_chamada(uuid) from public, anon, authenticated;
grant execute on function public.fn_billing_debitar_chamada(uuid) to service_role;

-- 6. O conferidor diário, com a MESMA régua. Corpo copiado da última definição (1025).
create or replace function public.fn_billing_debitos_pendentes(p_org uuid, p_limite integer default 500)
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select c.id
  from public.llm_calls c, public.billing_settings s
  where s.id = 1
    and c.organization_id = p_org
    -- Item 3 da revisão (23/09/2026): sem s.pesos_alterados_em aqui, trocar
    -- um peso de 0 para um valor maior (ex.: embedding_indexar) faria este
    -- conferidor recalcular com o peso NOVO até 35 dias de chamada ANTIGA
    -- que nunca deveriam ter debitado nada (o peso vigente no momento da
    -- chamada era 0). greatest() ignora NULL sozinho (pesos_alterados_em
    -- nunca mudou = coluna nula = sem efeito nesta comparação).
    and c.created_at >= greatest(s.carteira_desde, s.pesos_alterados_em, now() - interval '35 days')
    and c.legacy_invocation_id is null
    and c.origem_da_chave = 'chave_da_instalacao'
    -- 1245: a mesma régua do débito: uma chamada de ponderado zero com custo real também é
    -- pendente (depois da marca debito_pelo_custo_desde).
    and public.fn_billing_debito_da_chamada(
          public.fn_billing_ponderado_da_chamada(
            c.purpose,
            c.status,
            c.audio_seconds,
            c.input_tokens,
            c.output_tokens,
            c.cache_read_tokens,
            s.peso_cache_leitura_pct,
            coalesce((s.pesos_por_proposito ->> c.purpose)::int, 100)
          ),
          case
            when s.debito_pelo_custo_desde is not null and c.created_at >= s.debito_pelo_custo_desde
            then coalesce(c.cost_cents, c.custo_estimado_cents)
          end,
          coalesce((s.pesos_por_proposito ->> c.purpose)::int, 100)
        ) > 0
    and not exists (
      select 1 from public.billing_token_ledger l where l.llm_call_id = c.id
    )
  order by c.created_at
  limit p_limite
$$;

revoke execute on function public.fn_billing_debitos_pendentes(uuid, integer) from public, anon, authenticated;
grant execute on function public.fn_billing_debitos_pendentes(uuid, integer) to service_role;

-- agent_worker (bypassrls) ganharia execute nas funções novas por alter default privileges: mesmo
-- bloco das partes da 0906 e da 1025.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'agent_worker') then
    execute 'revoke execute on function public.fn_billing_tokens_da_franquia_por_usd(), public.fn_billing_debito_da_chamada(bigint, numeric, int) from agent_worker';
  end if;
end
$$;

notify pgrst, 'reload schema';
