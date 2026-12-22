-- manifest: Registrar venda em qualquer negócio: tabela crm_lead_vendas (valor, dia, observação; visibilidade do negócio-pai, escrita só pela rota), o valor do negócio vira a soma das vendas enquanto houver venda (colunas valor_pelas_vendas e valor_digitado_cents em crm_leads, por gatilho) e a anonimização do contato apaga a observação das vendas preservando valor e data.
--
-- Decisões do dono do produto (21/12/2026):
--  1. O valor do negócio é a soma das VENDAS quando houver venda; sem venda, continua a soma dos
--     PRODUTOS (0972) ou o valor digitado.
--  2. A venda conta na meta no mês da venda, mesmo sem o negócio estar Ganho, e o mesmo negócio nunca
--     conta duas vezes (a leitura única é a view crm_ganhos, migration 1306).
--  3. O mesmo negócio aceita várias vendas (recompra).
--  4. A primeira venda num negócio já Ganho e com valor não apaga a receita que ele já contava: o banco
--     grava junto o VALOR DO FECHAMENTO, como venda, no instante do fechamento (`do_fechamento`). Quando
--     só ela sobra, sai também, e o negócio volta ao que era.
--  5. Negócio com venda registrada só o gerente para cima exclui (gatilho, além da rota).
--
-- Por que a soma mora em gatilho: o valor do negócio tem muitos escritores (ficha, importação,
-- automação, MCP, lote, proposta). A regra num lugar só vale para todos, como na 0972.
--
-- `valor_pelas_vendas` diz de onde vem o valor, e só o gatilho a escreve: quem mandar outro número é
-- ignorado enquanto houver venda. `valor_digitado_cents` guarda o valor de ANTES da primeira venda,
-- para devolvê-lo quando a última venda for apagada (se o negócio tiver produtos, volta a soma deles).
-- Negócio sem venda não muda em nada: a flag é falsa, a coluna é nula, e o gatilho segue a 0972.
--
-- Sem contato, moeda nem etiquetas na venda: os três são do negócio. Assim a fusão de contatos e a
-- LGPD alcançam a venda pelo negócio, e não há segunda cópia para divergir.
--
-- Escrita só pelo servidor (a rota confere permissão e visibilidade): `authenticated` tem SELECT.
-- Nenhum gatilho faz HTTP. Idempotente.

-- Tabelas quentes: se o lock não vier em 3 s, desiste em vez de enfileirar o atendimento atrás dele.
do $hb_1305$
begin
  perform set_config('lock_timeout', '3s', true);
  create table if not exists public.crm_lead_vendas (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    lead_id uuid not null references public.crm_leads(id) on delete cascade,
    valor_cents bigint not null,
    data date not null,
    -- O instante que os relatórios comparam: meio-dia do dia da venda no fuso da empresa. O gatilho preenche.
    vendida_em timestamptz not null,
    observacao text,
    -- O valor que o negócio já tinha quando recebeu a primeira venda depois de Ganho. Só o gatilho grava.
    do_fechamento boolean not null default false,
    created_by uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    -- Teto igual ao da tela (R$ 100 milhões): com 200 vendas a soma cabe no inteiro seguro do JavaScript.
    constraint crm_lead_vendas_valor_valido check (valor_cents > 0 and (do_fechamento or valor_cents <= 10000000000)),
    constraint crm_lead_vendas_data_valida check (do_fechamento or data >= date '2000-01-01'),
    constraint crm_lead_vendas_observacao_curta check (observacao is null or length(observacao) <= 500)
  );
  alter table public.crm_leads
    add column if not exists valor_pelas_vendas boolean not null default false,
    add column if not exists valor_digitado_cents bigint;
end
$hb_1305$;

create index if not exists crm_lead_vendas_org_vendida_em_idx
  on public.crm_lead_vendas (organization_id, vendida_em);
create index if not exists crm_lead_vendas_lead_idx
  on public.crm_lead_vendas (lead_id, data);
create unique index if not exists crm_lead_vendas_um_fechamento_uidx
  on public.crm_lead_vendas (lead_id) where do_fechamento;
-- Para o `set null` da exclusão de um usuário não varrer a tabela.
create index if not exists crm_lead_vendas_created_by_idx
  on public.crm_lead_vendas (created_by) where created_by is not null;

alter table public.crm_lead_vendas enable row level security;

-- LEITURA: a mesma visibilidade do negócio-pai (molde de crm_lead_itens na 0976).
drop policy if exists tenant_isolation_crm_lead_vendas_select on public.crm_lead_vendas;
create policy tenant_isolation_crm_lead_vendas_select on public.crm_lead_vendas
  for select using (
    public.fn_is_platform_admin()
    or (
      organization_id in (select public.fn_user_org_ids())
      and exists (
        select 1 from public.crm_leads l
         where l.id = crm_lead_vendas.lead_id
           and l.organization_id = crm_lead_vendas.organization_id
           and (l.organization_id in (select public.fn_orgs_com_visao_total())
                or public.fn_can_view_lead(l.organization_id, l.owner_user_id))
      )
    )
  );

-- A sessão sem o segundo fator também não lê (1006); no baseline a varredura da 1006 a encontra pronta.
do $hb_1305_mfa$
begin
  if to_regprocedure('public.fn_session_mfa_proven_rls()') is not null
     and not exists (select 1 from pg_policy
                      where polrelid = 'public.crm_lead_vendas'::regclass
                        and polname = 'sessao_com_prova_de_mfa') then
    execute 'create policy sessao_com_prova_de_mfa on public.crm_lead_vendas as restrictive for all to authenticated '
            'using ((select public.fn_session_mfa_proven_rls())) with check ((select public.fn_session_mfa_proven_rls()))';
  end if;
end
$hb_1305_mfa$;

revoke all on public.crm_lead_vendas from public, anon, authenticated;
grant select on public.crm_lead_vendas to authenticated;
grant all on public.crm_lead_vendas to service_role;

comment on table public.crm_lead_vendas is
  'Vendas registradas em UM negócio, em qualquer etapa (recompra permitida). Enquanto houver venda, crm_leads.value_cents é a soma delas (gatilho, 1305). Contato, moeda e dono são os do negócio.';
comment on column public.crm_lead_vendas.vendida_em is
  'Meio-dia de `data` no fuso da empresa, preenchido pelo gatilho: é o que os relatórios comparam com a janela.';
comment on column public.crm_lead_vendas.do_fechamento is
  'O valor que o negócio já Ganho tinha antes da primeira venda, no instante do fechamento. Gravada e removida pelo gatilho (1305).';
comment on column public.crm_lead_vendas.observacao is
  'Texto livre da equipe. Apagado quando o contato do negócio é anonimizado; valor e data ficam.';

comment on column public.crm_leads.valor_pelas_vendas is
  'Verdadeiro enquanto o negócio tem venda registrada: value_cents é a soma das vendas. Só o gatilho escreve (1305).';
comment on column public.crm_leads.valor_digitado_cents is
  'O valor que o negócio tinha antes da primeira venda, devolvido quando a última é apagada. Nulo sem vendas (1305).';

-- ---- a venda entra: do negócio certo, com teto, com o instante no fuso da empresa ----
create or replace function public.fn_crm_lead_vendas_antes()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_org uuid;
  v_contato uuid;
  v_fuso text;
  v_status text;
  v_valor bigint;
  v_fechado timestamptz;
  v_vendas bigint;
begin
  -- O lock do negócio faz duas vendas simultâneas passarem uma de cada vez pela contagem e pela soma.
  select l.organization_id, l.contact_id, l.status, l.value_cents, l.closed_at
    into v_org, v_contato, v_status, v_valor, v_fechado
    from public.crm_leads l where l.id = new.lead_id for no key update;
  if v_org is null or v_org is distinct from new.organization_id then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;

  select coalesce(
    (select o.timezone from public.organizations o
      where o.id = new.organization_id
        and exists (select 1 from pg_timezone_names z where z.name = o.timezone)),
    'America/Sao_Paulo') into v_fuso;

  -- Só este gatilho declara a venda do fechamento: de fora, é venda comum.
  if tg_op = 'INSERT' and pg_trigger_depth() = 1 then
    new.do_fechamento := false;
  end if;

  if tg_op = 'INSERT' and not new.do_fechamento then
    select count(*) into v_vendas from public.crm_lead_vendas v where v.lead_id = new.lead_id;
    if v_vendas >= 200 then
      raise exception 'Esse negócio já tem o máximo de vendas.' using errcode = 'PT422';
    end if;
    -- Já Ganho e com valor: aquele dinheiro é receita do dia do fechamento e continua lá. Entra antes
    -- desta venda, na mesma transação.
    if v_vendas = 0 and v_status = 'won' and v_valor > 0 and v_fechado is not null then
      insert into public.crm_lead_vendas
        (organization_id, lead_id, valor_cents, data, vendida_em, do_fechamento, created_by)
      values
        (new.organization_id, new.lead_id, v_valor, (v_fechado at time zone v_fuso)::date, v_fechado, true, new.created_by);
    end if;
  end if;

  -- A do fechamento guarda o instante exato do fechamento: nenhuma janela de relatório a move de dia.
  if not new.do_fechamento then
    new.vendida_em := (new.data + time '12:00') at time zone v_fuso;
  end if;

  -- Contato já anonimizado, o do negócio ou um vinculado, não volta a ganhar texto livre.
  if new.observacao is not null and exists (
    select 1 from public.contacts c
     where c.organization_id = new.organization_id and c.is_anonymized
       and (c.id = v_contato or c.id in (
             select k.target_id from public.crm_lead_links k
              where k.organization_id = new.organization_id
                and k.lead_id = new.lead_id and k.target_kind = 'contact'))
  ) then
    new.observacao := null;
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_crm_lead_vendas_antes() from public, anon, authenticated;

drop trigger if exists trg_crm_lead_vendas_antes on public.crm_lead_vendas;
create trigger trg_crm_lead_vendas_antes
  before insert or update of lead_id, organization_id, data, valor_cents, observacao on public.crm_lead_vendas
  for each row execute function public.fn_crm_lead_vendas_antes();

-- ---- a venda mudou: o valor do negócio se refaz ----
create or replace function public.fn_crm_lead_vendas_recalcula_valor()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_lead uuid;
  v_soma bigint;
  v_vendas bigint;
begin
  -- A empresa inteira está sendo apagada: não há valor a refazer, e mexer no negócio emitiria evento
  -- de uma organização que já não existe.
  if tg_op = 'DELETE' and not exists (select 1 from public.organizations o where o.id = old.organization_id) then
    return null;
  end if;

  for v_lead in
    select distinct x from unnest(array[
      case when tg_op in ('UPDATE', 'DELETE') then old.lead_id end,
      case when tg_op in ('INSERT', 'UPDATE') then new.lead_id end
    ]) as x where x is not null
    order by 1
  loop
    -- Trava ANTES de somar: a soma lida depois do lock já enxerga a venda concorrente confirmada.
    perform 1 from public.crm_leads l where l.id = v_lead for no key update;
    select count(*), coalesce(sum(v.valor_cents), 0)::bigint into v_vendas, v_soma
      from public.crm_lead_vendas v where v.lead_id = v_lead;

    -- Sobrou só o valor do fechamento: ele sai, e o negócio volta ao que era. A exclusão dispara este
    -- mesmo gatilho, que refaz o valor.
    if tg_op = 'DELETE' and v_vendas = 1 then
      delete from public.crm_lead_vendas v where v.lead_id = v_lead and v.do_fechamento;
      if found then
        continue;
      end if;
    end if;

    update public.crm_leads l
       set valor_pelas_vendas = (v_vendas > 0),
           value_cents = case when v_vendas > 0 then v_soma else l.value_cents end
     where l.id = v_lead
       and (l.valor_pelas_vendas is distinct from (v_vendas > 0)
            or (v_vendas > 0 and l.value_cents is distinct from v_soma));
  end loop;
  return null;
end;
$$;

revoke execute on function public.fn_crm_lead_vendas_recalcula_valor() from public, anon, authenticated;

drop trigger if exists trg_crm_lead_vendas_recalcula_valor on public.crm_lead_vendas;
create trigger trg_crm_lead_vendas_recalcula_valor
  after insert or delete or update of lead_id, valor_cents on public.crm_lead_vendas
  for each row execute function public.fn_crm_lead_vendas_recalcula_valor();

-- ---- o dono do valor do negócio: vendas, depois produtos, depois o digitado ----
-- Mesma função e mesmo gatilho da 0972, com as vendas na frente. Sem venda, o corpo é o de antes.
create or replace function public.fn_crm_leads_valor_pelos_itens()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_soma bigint;
  v_itens bigint;
  v_vendido bigint;
  v_vendas bigint;
begin
  if tg_op = 'INSERT' then
    -- Negócio novo não tem venda: a origem do valor não se declara de fora.
    new.valor_pelas_vendas := false;
    new.valor_digitado_cents := null;
    return new;
  end if;

  select count(*), coalesce(sum(v.valor_cents), 0)::bigint into v_vendas, v_vendido
    from public.crm_lead_vendas v where v.lead_id = new.id;

  if v_vendas > 0 then
    new.valor_digitado_cents := case when old.valor_pelas_vendas then old.valor_digitado_cents else old.value_cents end;
    new.valor_pelas_vendas := true;
    new.value_cents := v_vendido;
    return new;
  end if;

  new.valor_pelas_vendas := false;
  new.valor_digitado_cents := null;
  if old.valor_pelas_vendas then
    new.value_cents := old.valor_digitado_cents;
  end if;

  select count(*), coalesce(sum(round(i.quantidade * i.valor_unitario_cents)), 0)::bigint
    into v_itens, v_soma
    from public.crm_lead_itens i
   where i.lead_id = new.id;

  if v_itens > 0 then
    new.value_cents := v_soma;
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_crm_leads_valor_pelos_itens() from public, anon, authenticated;

-- ---- excluir negócio que tem venda: gerente para cima ----
-- A rota já recusa; aqui fica a garantia para quem apaga pela REST com a própria sessão. O servidor
-- (sem usuário na sessão) passa: a permissão dele é conferida na rota.
create or replace function public.fn_crm_leads_excluir_com_venda()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null
     and exists (select 1 from public.crm_lead_vendas v where v.lead_id = old.id)
     and not public.fn_is_platform_admin()
     and not coalesce(public.fn_role_at_least(old.organization_id, 'manager'), false) then
    raise exception 'Negócio com venda registrada só pode ser excluído por um gerente.' using errcode = '42501';
  end if;
  return old;
end;
$$;

revoke execute on function public.fn_crm_leads_excluir_com_venda() from public, anon, authenticated;

-- ---- LGPD: o contato anonimizado leva embora o texto livre da venda ----
-- Valor e data ficam: são da receita da empresa e não identificam ninguém. Cobre toda porta de
-- anonimização, porque todas ligam contacts.is_anonymized.
create or replace function public.fn_crm_lead_vendas_contato_anonimizado()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.crm_lead_vendas v
     set observacao = null
   where v.organization_id = new.organization_id
     and v.observacao is not null
     and v.lead_id in (
       select l.id from public.crm_leads l
        where l.organization_id = new.organization_id and l.contact_id = new.id
       union
       select k.lead_id from public.crm_lead_links k
        where k.organization_id = new.organization_id
          and k.target_kind = 'contact' and k.target_id = new.id
     );
  return null;
end;
$$;

revoke execute on function public.fn_crm_lead_vendas_contato_anonimizado() from public, anon, authenticated;

-- Os gatilhos das tabelas quentes, num bloco só, com o mesmo limite de espera.
do $hb_1305_gatilhos$
begin
  perform set_config('lock_timeout', '3s', true);
  create or replace trigger trg_crm_leads_valor_pelos_itens
    before update of value_cents, valor_pelas_vendas, valor_digitado_cents on public.crm_leads
    for each row
    when (new.value_cents is distinct from old.value_cents
          or new.valor_pelas_vendas is distinct from old.valor_pelas_vendas
          or new.valor_digitado_cents is distinct from old.valor_digitado_cents)
    execute function public.fn_crm_leads_valor_pelos_itens();
  create or replace trigger trg_crm_leads_valor_ao_nascer
    before insert on public.crm_leads
    for each row
    when (new.valor_pelas_vendas or new.valor_digitado_cents is not null)
    execute function public.fn_crm_leads_valor_pelos_itens();
  create or replace trigger trg_crm_leads_excluir_com_venda
    before delete on public.crm_leads
    for each row execute function public.fn_crm_leads_excluir_com_venda();
  create or replace trigger trg_crm_lead_vendas_contato_anonimizado
    after update of is_anonymized on public.contacts
    for each row
    when (new.is_anonymized and old.is_anonymized is distinct from true)
    execute function public.fn_crm_lead_vendas_contato_anonimizado();
end
$hb_1305_gatilhos$;

notify pgrst, 'reload schema';
