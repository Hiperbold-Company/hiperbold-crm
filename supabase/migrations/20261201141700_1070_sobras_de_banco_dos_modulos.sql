-- manifest: **Quatro sobras de banco dos módulos: a FK do caixa do Financeiro (`fn_financeiro_ligar_caixa_a_comanda`) deixa de juntar `drop constraint` e `add constraint` num ALTER só (o DROP levava `financial_entries` do núcleo a AccessExclusiveLock na primeira instalação); `fn_modulo_dados_compilar` deixa de chamar a varredura global `fn_proteger_modulo_provisionado()` (AccessExclusiveLock em ~84 tabelas) e protege só as tabelas que compilou; REFERENCES e TRIGGER de `anon`/`authenticated` saem das tabelas de Honorários, do Financeiro e de `catalog_products`, também dentro das provisionadoras.** Prova em `tests/invariants/sobras-de-banco-dos-modulos.test.ts` e `tests/invariants/honorarios-e-financeiro-instalam-sem-trava-no-nucleo.test.ts`.
-- 1070 — Sobras de banco dos módulos.
--
-- 1. FK do caixa. A guarda por EXISTÊNCIA (qualquer FK de `financial_entries.sale_id` para
--    `sales.id`, seja qual for o nome) continua a mesma. Muda a forma de criar: o
--    `drop constraint if exists … , add constraint …` num ALTER só levava o comando inteiro ao lock
--    do DROP (AccessExclusive) mesmo quando a constraint não existia. Agora o drop só roda, em
--    comando próprio, quando o NOME `financeiro_sale_id_fkey` está ocupado por outra coisa (a guarda
--    acima já disse que não é a FK certa); o `add constraint` sozinho toma ShareRowExclusive, que
--    não espera leitura em curso. Não há `not valid` + `validate`: os dois passos rodariam na mesma
--    transação da instalação e o ShareRowExclusive do `add` ficaria seguro até o commit do mesmo
--    jeito — só acrescentaria um ShareUpdateExclusive. Resultado final idêntico: mesmo nome, mesma
--    coluna, mesmo alvo, `on delete set null`.
-- 2. `fn_modulo_dados_compilar` (base: a ÚLTIMA definição, 0611). Troca a chamada da varredura
--    global pelo que ela fazia às tabelas que a compilação criou: RLS ligada, `revoke all … from
--    anon` e a policy `tenant_isolation_<t>_all` (régua e forma da última
--    `fn_proteger_tabelas_de_organizacao`: só onde a RLS ainda está desligada, policy `for select`),
--    e a regra de `fn_aplicar_travas_de_suporte` para tabela só do servidor: nenhuma
--    `support_write_*`. A tabela compilada é só do servidor por construção (o `revoke all … from
--    anon, authenticated` vem logo depois do `create table`), então o ramo que cria as três
--    restritivas nunca se aplica e não é escrito. `fn_aplicar_trava_de_modulo_inativo()` tem lista
--    fixa de sete tabelas de módulo oficial e não alcança `m_*`: não é chamada.
-- 3. REFERENCES/TRIGGER. Medido no Postgres do `test:db` (baseline + Honorários, Financeiro e
--    Cadências instalados): TRUNCATE para `authenticated` em 0 de 275 tabelas de `public` (a 0910
--    já o tirou do default ACL); REFERENCES e TRIGGER em 68 — 61 do núcleo e as 7 de Honorários e
--    Financeiro. O problema do núcleo é geral e fica para débito próprio; aqui saem só as do
--    escopo: as 7 tabelas dos dois módulos (no corpo das provisionadoras, para tabela criada
--    depois, e no bloco de topo, para a que já existe) e `catalog_products`. Cadências e as tabelas
--    dos módulos declarativos já nascem com `revoke all … from anon, authenticated`.
-- Idempotente: `create or replace`, revoke e um bloco com guarda de `to_regclass`; assinaturas e
-- privilégios de EXECUTE inalterados.

create or replace function public.fn_financeiro_ligar_caixa_a_comanda()
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if to_regclass('public.financial_entries') is null
     or to_regclass('public.sales') is null then
    return;
  end if;
  if exists (
    select 1
      from pg_constraint c
      join pg_attribute a
        on a.attrelid = c.conrelid
       and a.attnum = any (c.conkey)
     where c.contype = 'f'
       and c.conrelid = 'public.financial_entries'::regclass
       and c.confrelid = 'public.sales'::regclass
       and a.attname = 'sale_id'
  ) then
    return;
  end if;
  -- 1070: o nome próprio ocupado por outra coisa (a guarda acima já disse que não é a FK da
  -- relação) sai antes, em comando próprio — só aí há AccessExclusive. No caso comum o `add`
  -- abaixo roda sozinho e toma só ShareRowExclusive.
  if exists (
    select 1
      from pg_constraint c
     where c.conrelid = 'public.financial_entries'::regclass
       and c.conname = 'financeiro_sale_id_fkey'
  ) then
    alter table public.financial_entries drop constraint if exists financeiro_sale_id_fkey;
  end if;
  alter table public.financial_entries
    add constraint financeiro_sale_id_fkey
    foreign key (sale_id) references public.sales(id) on delete set null;
end $f$;

revoke execute on function public.fn_financeiro_ligar_caixa_a_comanda() from public, anon, authenticated;
grant execute on function public.fn_financeiro_ligar_caixa_a_comanda() to service_role;

create or replace function public.fn_honorarios_provisionar()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin
  create table if not exists public.honorarios_contratos (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,

    -- Preservado mesmo se o lead for excluído (mesma decisão de
    -- `financial_entries.sale_id`): o contrato é registro financeiro e sobrevive
    -- à linha operacional que o originou.
    lead_id uuid references public.crm_leads(id) on delete set null,

    -- `text` + CHECK, não enum (doutrina: enum é difícil de estender).
    modelo text not null check (modelo in ('fixo', 'exito', 'misto')),

    valor_fixo_cents bigint check (valor_fixo_cents is null or valor_fixo_cents > 0),
    percentual_exito numeric(5,2) check (percentual_exito is null or (percentual_exito > 0 and percentual_exito <= 100)),
    repasse_advogado_pct numeric(5,2) check (repasse_advogado_pct is null or (repasse_advogado_pct >= 0 and repasse_advogado_pct <= 100)),

    -- Modelo declara o campo que faz sentido: fixo pede valor, êxito pede
    -- percentual, misto pede os dois. Não impede o resto de ficar em branco.
    constraint honorarios_contratos_modelo_tem_o_campo check (
      (modelo = 'fixo' and valor_fixo_cents is not null)
      or (modelo = 'exito' and percentual_exito is not null)
      or (modelo = 'misto' and valor_fixo_cents is not null and percentual_exito is not null)
    ),

    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );

  create index if not exists honorarios_contratos_org_idx
    on public.honorarios_contratos (organization_id);
  create index if not exists honorarios_contratos_lead_idx
    on public.honorarios_contratos (organization_id, lead_id) where lead_id is not null;

  create table if not exists public.honorarios_parcelas (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    contrato_id uuid not null references public.honorarios_contratos(id) on delete cascade,

    numero integer not null check (numero > 0),
    vencimento date not null,
    valor_cents bigint not null check (valor_cents > 0),

    -- A MOEDA DA PARCELA (#3379). Linha de dinheiro carrega a sua unidade, como
    -- `financial_entries.currency` e `sales.currency`: herdar
    -- `organizations.currency` na hora de LER faria o histórico inteiro mudar de
    -- rótulo no dia em que a organização trocasse de moeda. O default é o
    -- backfill das parcelas que já existem (todas nasceram sem coluna, e o
    -- `financial_entries` delas nasceu em BRL).
    currency text not null default 'BRL' check (char_length(currency) = 3),

    -- Preservada mesmo se o lançamento do caixa for desfeito — a MESMA decisão
    -- de `financial_entries.sale_id`: o link é conveniência de navegação, nunca
    -- a fonte da verdade do valor ou da data.
    financial_entry_id uuid references public.financial_entries(id) on delete set null,

    status text not null default 'pendente' check (status in ('pendente', 'pago', 'atrasado')),

    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    constraint honorarios_parcelas_numero_unico unique (contrato_id, numero)
  );

  create index if not exists honorarios_parcelas_org_idx
    on public.honorarios_parcelas (organization_id);
  create index if not exists honorarios_parcelas_contrato_idx
    on public.honorarios_parcelas (organization_id, contrato_id);
  create index if not exists honorarios_parcelas_vencimento_idx
    on public.honorarios_parcelas (organization_id, vencimento) where status = 'pendente';

  -- ── RLS POR OPERAÇÃO (D5, ligada aqui e não pela rotina automática) ────────
  -- Molde da 0464 (propostas): uma policy por operação, espelhando as ROTAS,
  -- porque o PostgREST é porta tão aberta quanto elas (o JWT da sessão fala com
  -- ele direto; ver 0150) e o baseline dá GRANT ALL a `authenticated`.
  --   SELECT  qualquer papel da organização (GET /honorarios/... é `viewer`);
  --   INSERT  `manager` (POST de contrato e de parcela é `manager`);
  --   UPDATE  `manager` — nenhuma rota edita, e dinheiro não é coisa que
  --           `agent` configure (mesmo piso do caixa núcleo, migration 0350);
  --   DELETE  `manager`, e PARCELA PAGA NÃO SE APAGA: nem ela, nem o contrato
  --           que a tem (o `on delete cascade` levaria a parcela junto, e a
  --           cascata de FK não passa por RLS).
  -- A policy anterior era UMA só, `for all`, com USING = membro e WITH CHECK =
  -- manager+. DELETE só avalia o USING: `viewer` e `agent` apagavam contrato
  -- (com as parcelas) ou parcela paga (revisão do #1578).
  --
  -- Parcela paga é imutável pela sessão, e a sessão não marca parcela como
  -- paga: `pago` com `financial_entry_id` só nasce em fn_honorarios_parcela_pagar
  -- (definer, dona da tabela, não passa por aqui), que lança o caixa junto.
  -- Deixar a sessão escrever `status`/`financial_entry_id` à mão desfaria esse
  -- par: "pago" sem lançamento, ou "pendente" de novo para pagar duas vezes.
  -- A parcela só aponta para contrato da própria organização (a FK só confere
  -- que o contrato existe).
  alter table public.honorarios_contratos enable row level security;
  drop policy if exists tenant_isolation_honorarios_contratos_all on public.honorarios_contratos;

  drop policy if exists honorarios_contratos_select on public.honorarios_contratos;
  -- Cada `create policy` deste corpo ocupa DUAS linhas de propósito (#1906).
  -- O `update.sh` de v1.39.0 a v1.63.0 lê as regras do TEXTO deste arquivo
  -- (nome da regra e tabela na MESMA linha do create), até dentro de corpo de
  -- função, e cobrava estas 8 em instalação sem o módulo. Esse script antigo
  -- é o que roda na atualização (fica no disco), então o conserto dele não
  -- alcança quem atualiza: a forma do texto sim. Vigiado por
  -- tests/unit/adr-0002-funcao-provisionadora.test.ts.
  create policy honorarios_contratos_select
    on public.honorarios_contratos
    for select using (
      organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()
    );

  drop policy if exists honorarios_contratos_insert on public.honorarios_contratos;
  create policy honorarios_contratos_insert
    on public.honorarios_contratos
    for insert
    with check (public.fn_is_platform_admin_full()
                or (organization_id in (select public.fn_user_org_ids())
                    and public.fn_role_at_least(organization_id, 'manager')));

  drop policy if exists honorarios_contratos_update on public.honorarios_contratos;
  create policy honorarios_contratos_update
    on public.honorarios_contratos
    for update
    using (public.fn_is_platform_admin_full()
           or (organization_id in (select public.fn_user_org_ids())
               and public.fn_role_at_least(organization_id, 'manager')))
    with check (public.fn_is_platform_admin_full()
                or (organization_id in (select public.fn_user_org_ids())
                    and public.fn_role_at_least(organization_id, 'manager')));

  drop policy if exists honorarios_contratos_delete on public.honorarios_contratos;
  create policy honorarios_contratos_delete
    on public.honorarios_contratos
    for delete
    using ((public.fn_is_platform_admin_full()
            or (organization_id in (select public.fn_user_org_ids())
                and public.fn_role_at_least(organization_id, 'manager')))
           and not exists (select 1 from public.honorarios_parcelas p
                            where p.contrato_id = honorarios_contratos.id and p.status = 'pago'));
  revoke all on public.honorarios_contratos from anon;

  alter table public.honorarios_parcelas enable row level security;
  drop policy if exists tenant_isolation_honorarios_parcelas_all on public.honorarios_parcelas;

  drop policy if exists honorarios_parcelas_select on public.honorarios_parcelas;
  create policy honorarios_parcelas_select
    on public.honorarios_parcelas
    for select using (
      organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin()
    );

  drop policy if exists honorarios_parcelas_insert on public.honorarios_parcelas;
  create policy honorarios_parcelas_insert
    on public.honorarios_parcelas
    for insert
    with check ((public.fn_is_platform_admin_full()
                 or (organization_id in (select public.fn_user_org_ids())
                     and public.fn_role_at_least(organization_id, 'manager')))
                and status <> 'pago' and financial_entry_id is null
                and exists (select 1 from public.honorarios_contratos c
                             where c.id = contrato_id
                               and c.organization_id = honorarios_parcelas.organization_id));

  drop policy if exists honorarios_parcelas_update on public.honorarios_parcelas;
  create policy honorarios_parcelas_update
    on public.honorarios_parcelas
    for update
    using ((public.fn_is_platform_admin_full()
            or (organization_id in (select public.fn_user_org_ids())
                and public.fn_role_at_least(organization_id, 'manager')))
           and status <> 'pago')
    with check ((public.fn_is_platform_admin_full()
                 or (organization_id in (select public.fn_user_org_ids())
                     and public.fn_role_at_least(organization_id, 'manager')))
                and status <> 'pago' and financial_entry_id is null
                and exists (select 1 from public.honorarios_contratos c
                             where c.id = contrato_id
                               and c.organization_id = honorarios_parcelas.organization_id));

  drop policy if exists honorarios_parcelas_delete on public.honorarios_parcelas;
  create policy honorarios_parcelas_delete
    on public.honorarios_parcelas
    for delete
    using ((public.fn_is_platform_admin_full()
            or (organization_id in (select public.fn_user_org_ids())
                and public.fn_role_at_least(organization_id, 'manager')))
           and status <> 'pago');
  revoke all on public.honorarios_parcelas from anon;

  comment on table public.honorarios_contratos is
    'Modelo de cobrança do caso (fixo/êxito/misto). Financeiro real (contas, lançamentos) é o caixa núcleo — este módulo só descreve o contrato.';
  comment on table public.honorarios_parcelas is
    'Calendário de parcelas do contrato. Pagar uma parcela cria um financial_entries e liga por financial_entry_id; não há tabela de "pagamento" própria.';

  -- RLS já ligada por nós, então esta rotina não mexe mais nelas (D5) — só
  -- aplica as travas de suporte, que dependem de RLS já estar de pé.
  -- 1067: no lugar de fn_proteger_modulo_provisionado(). Ela refaz as policies de suporte de
  -- TODA tabela de organização (drop/create policy = AccessExclusiveLock em ~84 tabelas do núcleo),
  -- e a instalação pela tela esperava cada leitura em curso até estourar o statement_timeout de
  -- 8 s (57014). Aqui a mesma proteção, só nas tabelas DESTE módulo: as três travas restritivas do
  -- suporte com a regra de fn_aplicar_travas_de_suporte (0274) — gravável por authenticated ganha
  -- as três, server-only fica sem nenhuma — e a trava de módulo inativo (1016), que só alcança as
  -- tabelas de módulo e só cria a policy que falta. RLS, isolamento e anon já estão acima.
  -- A varredura global segue nos blocos do topo do baseline (update.sh). Prova:
  -- tests/invariants/honorarios-e-financeiro-instalam-sem-trava-no-nucleo.test.ts.
  declare
    v_tabela text;
  begin
    foreach v_tabela in array array['honorarios_contratos', 'honorarios_parcelas'] loop
      continue when to_regclass(format('public.%I', v_tabela)) is null;
      -- 1070: REFERENCES e TRIGGER vêm no default ACL do Supabase em toda tabela nova; o módulo não
      -- os usa por authenticated. TRUNCATE já sai pelo default da 0910; fica na lista por cinto.
      execute format('revoke truncate, references, trigger on public.%I from anon, authenticated', v_tabela);
      execute format('drop policy if exists support_write_insert on public.%I', v_tabela);
      execute format('drop policy if exists support_write_update on public.%I', v_tabela);
      execute format('drop policy if exists support_write_delete on public.%I', v_tabela);
      continue when not (has_table_privilege('authenticated', format('public.%I', v_tabela), 'insert')
                         or has_table_privilege('authenticated', format('public.%I', v_tabela), 'update')
                         or has_table_privilege('authenticated', format('public.%I', v_tabela), 'delete'));
      execute format('create policy support_write_insert on public.%I as restrictive for insert to authenticated with check (public.fn_support_write_allowed(%I))', v_tabela, 'organization_id');
      execute format('create policy support_write_update on public.%I as restrictive for update to authenticated using (public.fn_support_write_allowed(%I)) with check (public.fn_support_write_allowed(%I))', v_tabela, 'organization_id', 'organization_id');
      execute format('create policy support_write_delete on public.%I as restrictive for delete to authenticated using (public.fn_support_write_allowed(%I))', v_tabela, 'organization_id');
    end loop;
  end;
  perform public.fn_aplicar_trava_de_modulo_inativo();
end;
$f$;

revoke execute on function public.fn_honorarios_provisionar() from public, anon, authenticated;
grant execute on function public.fn_honorarios_provisionar() to service_role;

create or replace function public.fn_financeiro_provisionar()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin

  -- ─── a comanda ───────────────────────────────────────────────────────────────
  create table if not exists public.sales (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,

    -- Número visível, por organização. `bigint` e não `serial`: a sequência é
    -- própria de cada tenant (ver `fn_proximo_numero_de_comanda`), e um serial
    -- global vazaria o volume de um cliente para outro.
    number bigint not null,

    contact_id uuid references public.contacts(id) on delete set null,
    -- Quem atendeu. `set null` porque a pessoa pode sair da equipe e a venda
    -- continua tendo acontecido.
    attendant_user_id uuid references auth.users(id) on delete set null,
    appointment_id uuid references public.calendar_appointments(id) on delete set null,

    status text not null default 'open'
      check (status in ('open', 'finalized', 'cancelled')),

    -- Desconto da COMANDA, separado do desconto de item. Fidelidade e comissão
    -- incidem sobre o item, nunca sobre este — senão um desconto de caixa
    -- reduziria o prêmio de quem atendeu.
    discount_cents bigint not null default 0 check (discount_cents >= 0),
    total_cents bigint not null default 0,
    currency text not null default 'BRL' check (char_length(currency) = 3),

    payment_method_id uuid references public.payment_methods(id) on delete restrict,

    notes text,
    finalized_at timestamptz,
    cancelled_at timestamptz,
    cancel_reason text,
    -- Estornada: a comanda continua finalizada e ganha o contra-lançamento.
    reversed_at timestamptz,
    reverse_reason text,

    created_by_user_id uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    -- Finalizar exige forma de pagamento: é ela que diz em que conta o dinheiro
    -- cai. Sem isso, a entrada não teria destino — e o CHECK diz isso no schema,
    -- não numa validação que alguém pode esquecer de chamar.
    constraint sales_finalizada_tem_forma
      check (status <> 'finalized' or payment_method_id is not null)
  );

  create unique index if not exists sales_org_numero_key on public.sales (organization_id, number);
  create index if not exists sales_org_status_idx on public.sales (organization_id, status, created_at desc);
  create index if not exists sales_org_contato_idx on public.sales (organization_id, contact_id);
  create index if not exists sales_appointment_idx on public.sales (appointment_id)
    where appointment_id is not null;

  -- ─── o item ──────────────────────────────────────────────────────────────────
  create table if not exists public.sale_items (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    -- `cascade` aqui e só aqui: item não existe fora da comanda, e comanda não é
    -- apagada (cancela). O cascade só dispara se a ORGANIZAÇÃO inteira sair.
    sale_id uuid not null references public.sales(id) on delete cascade,

    -- O que foi feito. `event_type_id` porque, neste produto, o catálogo de
    -- serviços JÁ é `calendar_event_types` — criar uma tabela de serviços ao lado
    -- seria a segunda fonte da mesma verdade.
    event_type_id uuid references public.calendar_event_types(id) on delete restrict,
    -- Congelado na inclusão: o nome muda, a linha da venda não.
    description text not null,

    attendant_user_id uuid references auth.users(id) on delete set null,

    quantity integer not null default 1 check (quantity > 0),
    unit_price_cents bigint not null check (unit_price_cents >= 0),
    discount_cents bigint not null default 0 check (discount_cents >= 0),
    total_cents bigint not null,

    -- ⚠️ RESOLVIDA NA INCLUSÃO e gravada aqui. A finalização não recalcula:
    -- mudar a regra amanhã não mexe no que já foi combinado ontem.
    commission_percent numeric(5, 2) not null default 0
      check (commission_percent >= 0 and commission_percent <= 100),

    created_at timestamptz not null default now()
  );

  create index if not exists sale_items_sale_idx on public.sale_items (sale_id);
  create index if not exists sale_items_org_idx on public.sale_items (organization_id, created_at desc);

  -- ─── a regra de comissão ─────────────────────────────────────────────────────
  --
  -- Precedência: (pessoa + serviço) → (pessoa) → (serviço). A mais específica
  -- vence, e é por isso que as três colunas são nullable com um índice único por
  -- combinação — não há linha "curinga" mágica, há ausência.
  create table if not exists public.commission_rules (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,

    attendant_user_id uuid references auth.users(id) on delete cascade,
    event_type_id uuid references public.calendar_event_types(id) on delete cascade,

    percent numeric(5, 2) not null check (percent >= 0 and percent <= 100),

    created_at timestamptz not null default now(),

    -- Pelo menos um dos dois: uma regra sem pessoa E sem serviço seria a regra
    -- "de tudo", que é o default da organização e mora em outro lugar.
    constraint commission_rules_tem_alvo
      check (attendant_user_id is not null or event_type_id is not null)
  );

  -- `coalesce` no índice: NULL não colide com NULL numa UNIQUE, e sem isto duas
  -- regras "só para a Ana" passariam as duas, em silêncio.
  create unique index if not exists commission_rules_alvo_key on public.commission_rules (
    organization_id,
    coalesce(attendant_user_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(event_type_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

  -- ─── a comissão gerada ───────────────────────────────────────────────────────
  create table if not exists public.commissions (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    sale_item_id uuid not null references public.sale_items(id) on delete cascade,
    attendant_user_id uuid not null references auth.users(id) on delete restrict,

    percent numeric(5, 2) not null,
    amount_cents bigint not null,

    status text not null default 'pending' check (status in ('pending', 'paid', 'reversed')),
    paid_at timestamptz,
    reversed_at timestamptz,

    created_at timestamptz not null default now()
  );

  create unique index if not exists commissions_item_key on public.commissions (sale_item_id);
  create index if not exists commissions_org_pessoa_idx
    on public.commissions (organization_id, attendant_user_id, status);

  -- ─── o livro-razão da fidelidade ─────────────────────────────────────────────
  --
  -- LEDGER, não saldo. O saldo do cliente é `sum(points)` e nunca uma coluna:
  -- guardar o saldo faria o primeiro estorno divergir em silêncio.
  create table if not exists public.loyalty_ledger (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    contact_id uuid not null references public.contacts(id) on delete cascade,

    -- Assinado: ganhar é positivo, resgatar é negativo. Uma coluna de "tipo" ao
    -- lado seria a segunda forma de dizer o mesmo sinal.
    points integer not null,
    reason text not null,

    sale_id uuid references public.sales(id) on delete set null,
    sale_item_id uuid references public.sale_items(id) on delete set null,

    -- Idempotência do ganho: finalizar a mesma comanda duas vezes não dá ponto
    -- em dobro. A UNIQUE parcial é a garantia, não a boa intenção de quem chama.
    idempotency_key text,

    created_by_user_id uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now()
  );

  create unique index if not exists loyalty_ledger_idem_key
    on public.loyalty_ledger (organization_id, idempotency_key)
    where idempotency_key is not null;
  create index if not exists loyalty_ledger_contato_idx
    on public.loyalty_ledger (organization_id, contact_id, created_at desc);
  -- 0354 — a regra de comissão entra no catálogo, e para isso INATIVA em vez de
  -- sumir: o percentual já aplicado está congelado no item, então apagar perderia
  -- a resposta a "por que aquela comanda saiu com este percentual".
  alter table public.commission_rules
    add column if not exists name text not null default 'Regra de comissão';

  alter table public.commission_rules
    add column if not exists is_active boolean not null default true;

  comment on column public.commission_rules.is_active is
    'Regra em vigor. Inativa em vez de apagar: o percentual já aplicado está congelado no item, e o que se perderia é a resposta a "por que aquela comanda saiu com este percentual".';

  create index if not exists commission_rules_org_ativas_idx
    on public.commission_rules (organization_id, event_type_id, attendant_user_id)
    where is_active;

  -- 0352 — uma comanda por agendamento. PARCIAL nas duas condições: comanda avulsa
  -- é a maioria e não se exclui de comanda de agendamento, e comanda cancelada
  -- deixa de valer (sem isto, cancelar por engano trancaria o agendamento para
  -- sempre, sem conserto pela tela).
  create unique index if not exists sales_agendamento_unico_idx
    on public.sales (organization_id, appointment_id)
    where appointment_id is not null and status <> 'cancelled';

  -- Os comentários das tabelas da comanda moram AQUI, e não no bloco do RLS do
  -- núcleo: `comment on table` no baseline recriaria as tabelas num banco onde o
  -- módulo não está instalado — que é exatamente o que a D2 proíbe.
  comment on table public.sales is
    'A comanda. Cancela, nunca apaga. `number` é sequencial por organização e não reinicia.';
  comment on table public.loyalty_ledger is
    'Livro-razão de fidelidade. O saldo do cliente é sum(points) — NUNCA uma coluna.';

  -- A FK do caixa (`financial_entries.sale_id → sales.id`) SAIU do corpo: molde da
  -- onda 10 proíbe corpo de provisionadora alterar tabela do núcleo. Ela passou a
  -- `fn_financeiro_ligar_caixa_a_comanda()`, definida no fim do bloco desta
  -- migration (mesmo código da cadeia, gate `apendice-do-baseline-nao-diverge`):
  -- a provisionadora chama a rotina, e o topo também — onde a comanda já existe,
  -- a FK nasce na própria passada do kit. A conferência é por EXISTÊNCIA de
  -- qualquer FK da relação, para não criar a segunda onde já há
  -- `financial_entries_sale_id_fkey` (item 5 do #1907).

  -- ── RLS das cinco tabelas, declarada por ESTA função (#1906 + D5) ──────────
  -- A rotina 0325 (`fn_proteger_tabelas_de_organizacao`) só enxerga tabela com
  -- RLS DESLIGADA: ligando aqui a decisão do módulo prevalece, e o `revoke` de
  -- `anon` vem junto porque é a MESMA rotina que o faria — se ela não enxerga a
  -- tabela, ela não faz por nós.
  --
  -- Cada `create policy` deste corpo ocupa DUAS linhas de propósito (issue
  -- #1906): a conferência antiga do `update.sh` (v1.39.0 a v1.63.0) casava o
  -- nome da policy e o `on public.` na MESMA linha e abortava a atualização
  -- de quem tem o módulo instalado. É a quebra entre as duas linhas que tira
  -- a regra do olhar daquela varredura sem tirar a regra da tabela.
  --
  -- 0533 (#2115): o `tenant_isolation_<t>_all` virou o PAR `_read`/`_write`,
  -- o mesmo desenho que o baseline dá a `financial_entries` no núcleo. Leitura
  -- com a função pura (o `support_readonly` continua LENDO a comanda); escrita
  -- com `scope='full'` e papel `agent+` — era isso que a política larga escondia:
  -- sem o par, quem só lê escrevia a comanda inteira. O `drop ... _all` fica em
  -- cada bloco para o reaplicar (D6) converter banco provisionado pela versão
  -- antiga do corpo, e o par nasce AQUI porque a rotina 0325 só enxerga tabela
  -- com RLS DESLIGADA — estas já nascem ligadas.
  alter table public.sales enable row level security;
  revoke all on public.sales from anon;
  drop policy if exists tenant_isolation_sales_all on public.sales;
  drop policy if exists tenant_isolation_sales_read on public.sales;
  create policy tenant_isolation_sales_read
    on public.sales for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_sales_write on public.sales;
  create policy tenant_isolation_sales_write
    on public.sales for all
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin_full())
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );

  alter table public.sale_items enable row level security;
  revoke all on public.sale_items from anon;
  drop policy if exists tenant_isolation_sale_items_all on public.sale_items;
  drop policy if exists tenant_isolation_sale_items_read on public.sale_items;
  create policy tenant_isolation_sale_items_read
    on public.sale_items for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_sale_items_write on public.sale_items;
  create policy tenant_isolation_sale_items_write
    on public.sale_items for all
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin_full())
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );

  alter table public.commission_rules enable row level security;
  revoke all on public.commission_rules from anon;
  drop policy if exists tenant_isolation_commission_rules_all on public.commission_rules;
  drop policy if exists tenant_isolation_commission_rules_read on public.commission_rules;
  create policy tenant_isolation_commission_rules_read
    on public.commission_rules for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_commission_rules_write on public.commission_rules;
  create policy tenant_isolation_commission_rules_write
    on public.commission_rules for all
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin_full())
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );

  alter table public.commissions enable row level security;
  revoke all on public.commissions from anon;
  drop policy if exists tenant_isolation_commissions_all on public.commissions;
  drop policy if exists tenant_isolation_commissions_read on public.commissions;
  create policy tenant_isolation_commissions_read
    on public.commissions for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_commissions_write on public.commissions;
  create policy tenant_isolation_commissions_write
    on public.commissions for all
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin_full())
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );

  alter table public.loyalty_ledger enable row level security;
  revoke all on public.loyalty_ledger from anon;
  drop policy if exists tenant_isolation_loyalty_ledger_all on public.loyalty_ledger;
  drop policy if exists tenant_isolation_loyalty_ledger_read on public.loyalty_ledger;
  create policy tenant_isolation_loyalty_ledger_read
    on public.loyalty_ledger for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_loyalty_ledger_write on public.loyalty_ledger;
  create policy tenant_isolation_loyalty_ledger_write
    on public.loyalty_ledger for all
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin_full())
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );

    -- D5: a proteção na MESMA transação. Sem esta linha a tabela nasce com a anon
    -- key podendo ler tudo — `baseline.sql:4748` dá, por
    -- `alter default privileges`, privilégio total a `anon` no que nasce depois.
    -- Hiperbold (0995): as policies por papel da 0923 (D-138, D-127) substituem o par
    -- _read/_write amplo acima, na MESMA transação. Sem isto quem instala o módulo depois do
    -- baseline recebe a escrita `for all` de agent, com delete, em vez da régua do fork.
    perform public.fn_financeiro_policies_por_papel();

    -- 1067: no lugar de fn_proteger_modulo_provisionado(). Ela refaz as policies de suporte de
    -- TODA tabela de organização (drop/create policy = AccessExclusiveLock em ~84 tabelas do núcleo),
    -- e a instalação pela tela esperava cada leitura em curso até estourar o statement_timeout de
    -- 8 s (57014). Aqui a mesma proteção, só nas tabelas DESTE módulo: as três travas restritivas do
    -- suporte com a regra de fn_aplicar_travas_de_suporte (0274) — gravável por authenticated ganha
    -- as três, server-only fica sem nenhuma — e a trava de módulo inativo (1016), que só alcança as
    -- tabelas de módulo e só cria a policy que falta. RLS, isolamento e anon já estão acima.
    -- A varredura global segue nos blocos do topo do baseline (update.sh). Prova:
    -- tests/invariants/honorarios-e-financeiro-instalam-sem-trava-no-nucleo.test.ts.
    declare
      v_tabela text;
    begin
      foreach v_tabela in array array['sales', 'sale_items', 'commission_rules', 'commissions', 'loyalty_ledger'] loop
        continue when to_regclass(format('public.%I', v_tabela)) is null;
        -- 1070: REFERENCES e TRIGGER vêm no default ACL do Supabase em toda tabela nova; o módulo não
        -- os usa por authenticated. TRUNCATE já sai pelo default da 0910; fica na lista por cinto.
        execute format('revoke truncate, references, trigger on public.%I from anon, authenticated', v_tabela);
        execute format('drop policy if exists support_write_insert on public.%I', v_tabela);
        execute format('drop policy if exists support_write_update on public.%I', v_tabela);
        execute format('drop policy if exists support_write_delete on public.%I', v_tabela);
        continue when not (has_table_privilege('authenticated', format('public.%I', v_tabela), 'insert')
                           or has_table_privilege('authenticated', format('public.%I', v_tabela), 'update')
                           or has_table_privilege('authenticated', format('public.%I', v_tabela), 'delete'));
        execute format('create policy support_write_insert on public.%I as restrictive for insert to authenticated with check (public.fn_support_write_allowed(%I))', v_tabela, 'organization_id');
        execute format('create policy support_write_update on public.%I as restrictive for update to authenticated using (public.fn_support_write_allowed(%I)) with check (public.fn_support_write_allowed(%I))', v_tabela, 'organization_id', 'organization_id');
        execute format('create policy support_write_delete on public.%I as restrictive for delete to authenticated using (public.fn_support_write_allowed(%I))', v_tabela, 'organization_id');
      end loop;
    end;
    perform public.fn_aplicar_trava_de_modulo_inativo();

    -- A comanda alcançada por SEÇÃO declarada (D8, migration 0485), não por passo
    -- escrito na cascata: `notes`/`cancel_reason`/`reverse_reason` são texto da
    -- pessoa, e a redação passou a acontecer no gatilho `trg_lgpd_secoes_de_modulo`,
    -- nos DOIS caminhos de anonimização — sem o núcleo nomear `sales`.
    perform public.fn_financeiro_declarar_secoes_lgpd();

    -- A FK do caixa, que o molde não deixa o corpo criar: sai para a rotina própria
    -- do fim do bloco, com guarda de `to_regclass` e conferência de qualquer FK.
    perform public.fn_financeiro_ligar_caixa_a_comanda();
  end
$f$;
revoke execute on function public.fn_financeiro_provisionar() from public, anon, authenticated;
grant execute on function public.fn_financeiro_provisionar() to service_role;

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

-- Banco que já tem as tabelas: o corpo novo das provisionadoras só roda na próxima instalação ou
-- reaplicação. Guarda de `to_regclass`: no banco novo as tabelas de módulo ainda não existem.
do $sobras_1070$
declare
  v_tabela text;
begin
  foreach v_tabela in array array['honorarios_contratos', 'honorarios_parcelas', 'sales', 'sale_items',
                                  'commission_rules', 'commissions', 'loyalty_ledger', 'catalog_products'] loop
    continue when to_regclass(format('public.%I', v_tabela)) is null;
    execute format('revoke truncate, references, trigger on public.%I from anon, authenticated', v_tabela);
  end loop;
end
$sobras_1070$;
