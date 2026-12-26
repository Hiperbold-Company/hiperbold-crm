\set ON_ERROR_STOP on
-- SÓ LEITURA. Tarefas já ligadas à demanda de outra empresa (o esperado é 0). A 1318 não altera nenhuma.
begin read only;
select t.id tarefa, t.organization_id empresa_da_tarefa, d.organization_id empresa_da_demanda
  from public.crm_tasks t join public.demandas d on d.id = t.demanda_id
 where d.organization_id is distinct from t.organization_id;
rollback;
