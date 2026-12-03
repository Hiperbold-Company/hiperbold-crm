-- manifest: **Tarefa que se repete (porte do oficial 1.114/1.120/1.123, #4595).** `crm_tasks` ganha `recurrence` (jsonb: a regra da SÉRIE — diária, semanal em dias escolhidos ou mensal num dia do mês, com a hora de parede no fuso da organização e `ativa`) e `recurrence_source_id` (a série que gerou a ocorrência). Índice único `(recurrence_source_id, due_date)` é a trava: a mesma ocorrência nunca nasce duas vezes, nem quando a conclusão e o cron `task-recurrence` chegam juntos. Apagar a série solta as ocorrências (set null), não apaga o histórico. Espelho no apêndice do `supabase/baseline.sql`.
--
-- A regra mora na própria tarefa (a linha com `recurrence` preenchido e `recurrence_source_id`
-- nulo é a SÉRIE); a ocorrência gerada é uma tarefa irmã com `recurrence` nulo e o vínculo
-- preenchido. Tarefa sem repetição fica exatamente como era: as duas colunas nascem nulas.
--
-- `on delete set null` e não `cascade` (diferença deliberada do oficial): apagar a tarefa que
-- carrega a regra não pode levar junto as ocorrências já concluídas — elas são história
-- (anti-pattern 7 do CLAUDE.md, cascade fantasma). A ocorrência solta vira tarefa avulsa.
--
-- `recurrence_source_id` nunca vem do corpo da requisição: só o servidor o grava, sempre com
-- uma série da MESMA organização (lida com filtro de organização em
-- `lib/tarefas/recorrencia.ts`). Mesmo assim o gatilho de vínculos da 0938 passa a cobri-lo
-- (abaixo): a REST com a service key também escreve, e o alvo tem de ser uma SÉRIE da mesma
-- organização.
--
-- `recurrence_tentada_em` é o recuo do agendador: a série tentada há pouco vai para o fim da fila,
-- e a que falha sempre (título que interpola vazio, por exemplo) não ocupa toda rodada.
--
-- Contato anonimizado (LGPD) desliga as séries ligadas a ele ou a um negócio dele: a rotina não
-- pode seguir gerando tarefa sobre quem pediu para sair.
--
-- Reaplicável: `add column if not exists`, troca do CHECK num bloco DO, índices `if not exists`.

alter table public.crm_tasks
  add column if not exists recurrence jsonb,
  add column if not exists recurrence_source_id uuid
    references public.crm_tasks(id) on delete set null,
  add column if not exists recurrence_tentada_em timestamptz;

comment on column public.crm_tasks.recurrence is
  'Migration 1055 (fork Hiperbold): regra da SÉRIE {"tipo":"diaria|semanal|mensal","dias":[0..6 domingo=0],"dia_do_mes":1..31|null,"hora":0..23,"ativa":true}, no fuso da organização. Nula = tarefa avulsa ou ocorrência gerada.';
comment on column public.crm_tasks.recurrence_source_id is
  'Migration 1055 (fork Hiperbold): a série que gerou esta ocorrência. Nula nas tarefas avulsas e na própria série. Gravada só pelo servidor.';
comment on column public.crm_tasks.recurrence_tentada_em is
  'Migration 1055 (fork Hiperbold): última vez que o agendador tentou gerar a próxima ocorrência desta série. Ordem da varredura (recuo).';

-- Forma do JSON: só "é objeto". O leitor (`normalizarRegra`) é tolerante e descarta a série torta
-- sem derrubar a conclusão; uma constraint de shape exato recusaria linha que o produto sabe ler.
do $hb_1055_forma$
begin
  alter table public.crm_tasks drop constraint if exists crm_tasks_recurrence_forma;
  alter table public.crm_tasks
    add constraint crm_tasks_recurrence_forma
    check (recurrence is null or jsonb_typeof(recurrence) = 'object');
end
$hb_1055_forma$;

-- A trava da ocorrência repetida. Parcial: a maioria das linhas não tem série, e `due_date` nulo
-- nunca é ocorrência gerada.
create unique index if not exists crm_tasks_recurrence_ocorrencia_unica
  on public.crm_tasks (recurrence_source_id, due_date)
  where recurrence_source_id is not null and due_date is not null;

-- A varredura do cron: só as séries (com regra e sem vínculo).
create index if not exists crm_tasks_series_idx
  on public.crm_tasks (organization_id)
  where recurrence is not null and recurrence_source_id is null;

-- O gatilho de vínculos da 0938 passa a conferir `recurrence_source_id`: mesma organização e o
-- alvo é uma SÉRIE (tem regra e não é ele mesmo ocorrência). Só no insert ou quando o campo muda,
-- como os demais: ocorrência antiga de série que depois parou de repetir não é varrida.
create or replace function public.fn_crm_tasks_vinculos_da_organizacao()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.lead_id is not null
     and (tg_op = 'INSERT' or new.lead_id is distinct from old.lead_id or new.organization_id is distinct from old.organization_id)
     and exists (
       select 1 from public.crm_leads p
        where p.id = new.lead_id
          and p.organization_id is distinct from new.organization_id
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;

  if new.contact_id is not null
     and (tg_op = 'INSERT' or new.contact_id is distinct from old.contact_id or new.organization_id is distinct from old.organization_id)
     and exists (
       select 1 from public.contacts p
        where p.id = new.contact_id
          and p.organization_id is distinct from new.organization_id
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;

  if new.assigned_to is not null
     and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to or new.organization_id is distinct from old.organization_id)
     and not exists (
       select 1 from public.user_organizations uo
        where uo.user_id = new.assigned_to
          and uo.organization_id = new.organization_id
          and uo.revoked_at is null
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;

  if new.recurrence_source_id is not null
     and (tg_op = 'INSERT' or new.recurrence_source_id is distinct from old.recurrence_source_id or new.organization_id is distinct from old.organization_id)
     and not exists (
       select 1 from public.crm_tasks s
        where s.id = new.recurrence_source_id
          and s.organization_id = new.organization_id
          and s.recurrence is not null
          and s.recurrence_source_id is null
     )
  then
    raise exception 'Registro vinculado não encontrado.' using errcode = '23503';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_crm_tasks_vinculos_da_organizacao() from public, anon, authenticated;

do $hb_1055_vinculos$
begin
 perform set_config('lock_timeout','3s',true);
 drop trigger if exists trg_crm_tasks_vinculos_da_organizacao on public.crm_tasks;
 create trigger trg_crm_tasks_vinculos_da_organizacao
   before insert or update of lead_id, contact_id, assigned_to, organization_id, recurrence_source_id on public.crm_tasks
   for each row execute function public.fn_crm_tasks_vinculos_da_organizacao();
end
$hb_1055_vinculos$;

-- Contato anonimizado desliga as séries dele (e as dos negócios dele). Não apaga nada: as
-- ocorrências já criadas seguem o cascade de redação de sempre. Security definer com search_path
-- fixo (termina em pg_temp): quem anonimiza pode não ver a tarefa pela RLS. Não é RPC.
create or replace function public.fn_crm_tasks_desliga_serie_de_anonimizado()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.crm_tasks t
     set recurrence = t.recurrence || '{"ativa": false}'::jsonb
   where t.organization_id = new.organization_id
     and t.recurrence is not null
     and t.recurrence_source_id is null
     and t.recurrence->'ativa' is distinct from 'false'::jsonb
     and (
       t.contact_id = new.id
       or t.lead_id in (
         select l.id from public.crm_leads l
          where l.contact_id = new.id
            and l.organization_id = new.organization_id
       )
       or t.lead_id in (
         select ll.lead_id from public.crm_lead_links ll
          where ll.target_kind = 'contact'
            and ll.target_id = new.id
            and ll.organization_id = new.organization_id
       )
     );
  return null;
end;
$$;

revoke execute on function public.fn_crm_tasks_desliga_serie_de_anonimizado() from public, anon, authenticated;

do $hb_1055_anonimizado$
begin
 perform set_config('lock_timeout','3s',true);
 drop trigger if exists trg_contacts_anonimizado_desliga_series on public.contacts;
 create trigger trg_contacts_anonimizado_desliga_series
   after update of is_anonymized on public.contacts
   for each row
   when (new.is_anonymized = true and coalesce(old.is_anonymized, false) = false)
   execute function public.fn_crm_tasks_desliga_serie_de_anonimizado();
end
$hb_1055_anonimizado$;

notify pgrst, 'reload schema';
