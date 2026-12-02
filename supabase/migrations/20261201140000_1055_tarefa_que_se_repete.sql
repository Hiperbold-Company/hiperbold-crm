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
-- `lib/tarefas/recorrencia.ts`). Por isso o gatilho de vínculos da 0938 não precisa cobri-lo.
--
-- Reaplicável: `add column if not exists`, troca do CHECK num bloco DO, índices `if not exists`.

alter table public.crm_tasks
  add column if not exists recurrence jsonb,
  add column if not exists recurrence_source_id uuid
    references public.crm_tasks(id) on delete set null;

comment on column public.crm_tasks.recurrence is
  'Migration 1055 (fork Hiperbold): regra da SÉRIE {"tipo":"diaria|semanal|mensal","dias":[0..6 domingo=0],"dia_do_mes":1..31|null,"hora":0..23,"ativa":true}, no fuso da organização. Nula = tarefa avulsa ou ocorrência gerada.';
comment on column public.crm_tasks.recurrence_source_id is
  'Migration 1055 (fork Hiperbold): a série que gerou esta ocorrência. Nula nas tarefas avulsas e na própria série. Gravada só pelo servidor.';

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

notify pgrst, 'reload schema';
