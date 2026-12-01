-- manifest: agent_inbox_items ganha agent_id e contact_id (nulos, on delete set null), derivados do ref_kind por trigger e por backfill; a Central de alertas mostra Agente e Contato sem varrer tabela alheia a cada leitura.
-- Colunas de ALVO do alerta. Só ponteiros: o nome vem do join (e o do contato anonimizado já vem anonimizado).
alter table public.agent_inbox_items
  add column if not exists agent_id uuid references public.ai_agents(id) on delete set null;
alter table public.agent_inbox_items
  add column if not exists contact_id uuid references public.contacts(id) on delete set null;

create index if not exists agent_inbox_items_contact_idx
  on public.agent_inbox_items (organization_id, contact_id) where contact_id is not null;
create index if not exists agent_inbox_items_agent_idx
  on public.agent_inbox_items (organization_id, agent_id) where agent_id is not null;

-- Deriva agente/contato do ref_kind quando o emissor não os informou. Cobre os emissores em SQL e em TS
-- de uma vez; filtra sempre pela organização da própria linha.
create or replace function public.fn_agent_inbox_derivar_alvo()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_contact uuid;
  v_agent uuid;
begin
  -- agent_id/contact_id informados por quem insere só valem se forem DESTA organização; senão descarta e deriva
  if new.organization_id is not null then
    if new.agent_id is not null and not exists (
      select 1 from public.ai_agents a where a.id = new.agent_id and a.organization_id = new.organization_id
    ) then
      new.agent_id := null;
    end if;
    if new.contact_id is not null and not exists (
      select 1 from public.contacts c where c.id = new.contact_id and c.organization_id = new.organization_id
    ) then
      new.contact_id := null;
    end if;
  end if;
  if new.organization_id is null or new.ref_id is null or (new.agent_id is not null and new.contact_id is not null) then
    return new;
  end if;
  if new.ref_kind = 'conversation' then
    select c.contact_id, c.active_ai_agent_id into v_contact, v_agent
      from public.conversations c where c.id = new.ref_id and c.organization_id = new.organization_id;
  elsif new.ref_kind = 'contact' then
    select c.id into v_contact from public.contacts c
      where c.id = new.ref_id and c.organization_id = new.organization_id;
  elsif new.ref_kind = 'lead' then
    select l.contact_id into v_contact from public.crm_leads l
      where l.id = new.ref_id and l.organization_id = new.organization_id;
  elsif new.ref_kind = 'appointment' then
    select a.contact_id, a.created_by_agent_id into v_contact, v_agent
      from public.calendar_appointments a where a.id = new.ref_id and a.organization_id = new.organization_id;
  elsif new.ref_kind = 'agent_case' then
    select cv.contact_id, k.agent_id into v_contact, v_agent
      from public.agent_cases k
      left join public.conversations cv on cv.id = k.conversation_id and cv.organization_id = k.organization_id
      where k.id = new.ref_id and k.organization_id = new.organization_id;
  elsif new.ref_kind = 'ai_agent' then
    select a.id into v_agent from public.ai_agents a
      where a.id = new.ref_id and a.organization_id = new.organization_id;
  end if;
  -- o que o emissor informou vence; só se preenche o que falta
  new.contact_id := coalesce(new.contact_id, v_contact);
  new.agent_id := coalesce(new.agent_id, v_agent);
  return new;
exception when others then
  -- derivar é acessório: nunca derruba a emissão do alerta
  return new;
end
$$;
-- Função de gatilho: quem dispara é o INSERT, que não pede EXECUTE. Ninguém a chama direto.
revoke execute on function public.fn_agent_inbox_derivar_alvo() from public, anon, authenticated;

drop trigger if exists trg_agent_inbox_derivar_alvo on public.agent_inbox_items;
create trigger trg_agent_inbox_derivar_alvo
  before insert on public.agent_inbox_items
  for each row execute function public.fn_agent_inbox_derivar_alvo();

-- Backfill best-effort (genérico, sem ids fixos).
update public.agent_inbox_items i set contact_id = c.contact_id, agent_id = coalesce(i.agent_id, c.active_ai_agent_id)
  from public.conversations c
  where i.ref_kind = 'conversation' and i.ref_id = c.id and c.organization_id = i.organization_id
    and i.contact_id is null and c.contact_id is not null;
update public.agent_inbox_items i set contact_id = c.id
  from public.contacts c
  where i.ref_kind = 'contact' and i.ref_id = c.id and c.organization_id = i.organization_id and i.contact_id is null;
update public.agent_inbox_items i set contact_id = l.contact_id
  from public.crm_leads l
  where i.ref_kind = 'lead' and i.ref_id = l.id and l.organization_id = i.organization_id
    and i.contact_id is null and l.contact_id is not null;
update public.agent_inbox_items i set contact_id = a.contact_id, agent_id = coalesce(i.agent_id, a.created_by_agent_id)
  from public.calendar_appointments a
  where i.ref_kind = 'appointment' and i.ref_id = a.id and a.organization_id = i.organization_id
    and i.contact_id is null and a.contact_id is not null;
update public.agent_inbox_items i set agent_id = coalesce(i.agent_id, k.agent_id), contact_id = cv.contact_id
  from public.agent_cases k
  left join public.conversations cv on cv.id = k.conversation_id and cv.organization_id = k.organization_id
  where i.ref_kind = 'agent_case' and i.ref_id = k.id and k.organization_id = i.organization_id
    and i.contact_id is null;
update public.agent_inbox_items i set agent_id = a.id
  from public.ai_agents a
  where i.ref_kind = 'ai_agent' and i.ref_id = a.id and a.organization_id = i.organization_id and i.agent_id is null;
