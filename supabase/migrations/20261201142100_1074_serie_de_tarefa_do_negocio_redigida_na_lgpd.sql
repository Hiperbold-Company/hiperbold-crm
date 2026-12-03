-- manifest: **Anonimizar o contato redige também a SÉRIE de tarefa presa a um negócio dele, e as ocorrências que ela gerou (débito da 1055).** `fn_redigir_tarefas_do_contato_anonimizado` (0210) só alcançava a tarefa com `contact_id` do titular; a série com `lead_id` de um negócio dele (pelo `crm_leads.contact_id` ou pelo `crm_lead_links`) e as ocorrências geradas guardavam título e descrição livres com nome e telefone. A função ganha o passo, com os mesmos vínculos que a cascata usa para redigir o negócio; o desligamento da série já era da 1055. Espelho no apêndice do `supabase/baseline.sql`.
--
-- O que a 1055 já fazia: `fn_crm_tasks_desliga_serie_de_anonimizado` põe `ativa: false` na série
-- presa ao contato, a um negócio dele ou a um negócio ligado a ele pelo `crm_lead_links`, e a série
-- desligada não gera mais nada (nem pela conclusão nem pelo agendador). O que faltava era o TEXTO:
-- a série presa só pelo negócio continuava com "Ligar para Fulano no 11 9…", e cada ocorrência
-- gerada copia esse título.
--
-- O alcance é o da série e das ocorrências dela, não o de toda tarefa do negócio: a tarefa avulsa
-- presa só ao negócio segue como era (fora deste débito). Ocorrência entra pela série que a gerou
-- (`recurrence_source_id`), mesmo que o negócio dela tenha sido trocado depois; série que parou de
-- repetir (`recurrence` nula) continua alcançada se ainda tem ocorrência ligada a ela.
--
-- Gatilho, não passo da cascata, pelo motivo da 0210: a transição `is_anonymized false → true` roda
-- na mesma transação e alcança qualquer caminho que anonimize. Dentro da cascata ela acontece no
-- passo 1, antes de o negócio ser redigido: os vínculos (`crm_leads.contact_id`, `crm_lead_links`)
-- ainda estão lá quando o gatilho lê.
--
-- O primeiro UPDATE é o da 0210, sem mudança. Reaplicável: `create or replace` e os mesmos
-- revoke/grant.

create or replace function public.fn_redigir_tarefas_do_contato_anonimizado()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.crm_tasks
     set title       = 'Tarefa anonimizada',
         description = null
   where organization_id = new.organization_id
     and contact_id = new.id;

  -- 1074: a série presa a um negócio do titular e as ocorrências dela.
  with negocios as (
    select l.id
      from public.crm_leads l
     where l.organization_id = new.organization_id
       and l.contact_id = new.id
    union
    select ll.lead_id
      from public.crm_lead_links ll
     where ll.organization_id = new.organization_id
       and ll.target_kind = 'contact'
       and ll.target_id = new.id
  ),
  series as (
    select s.id
      from public.crm_tasks s
     where s.organization_id = new.organization_id
       and s.recurrence_source_id is null
       and s.lead_id in (select id from negocios)
       and (
         s.recurrence is not null
         or exists (
           select 1 from public.crm_tasks o
            where o.recurrence_source_id = s.id
              and o.organization_id = s.organization_id
         )
       )
  )
  update public.crm_tasks t
     set title       = 'Tarefa anonimizada',
         description = null
   where t.organization_id = new.organization_id
     and (
       t.id in (select id from series)
       or t.recurrence_source_id in (select id from series)
       or (t.recurrence_source_id is not null and t.lead_id in (select id from negocios))
     )
     and (t.title is distinct from 'Tarefa anonimizada' or t.description is not null);

  return new;
end;
$$;

revoke execute on function public.fn_redigir_tarefas_do_contato_anonimizado() from public, anon, authenticated;
grant  execute on function public.fn_redigir_tarefas_do_contato_anonimizado() to service_role;
