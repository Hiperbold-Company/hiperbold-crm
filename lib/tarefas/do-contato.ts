/**
 * "ESTA TAREFA É DESTE CONTATO?" — um predicado, três usos.
 *
 * `crm_tasks.contact_id` é NULO quando a tarefa nasceu presa só a um negócio
 * (a tela permite escolher o negócio sem o contato). Comparar só a coluna
 * recusaria a tarefa legítima do MESMO cliente vinculada pelo negócio; ignorar
 * a coluna abriria a tarefa de outro cliente. A regra é a do oficial
 * (`case "tarefa"` de `escopo-das-escritas.ts`): o contato da tarefa, ou — sem
 * ele — o contato do negócio. Sem nenhum dos dois, NÃO é do contato.
 *
 * Usado pela lista e pela conclusão do agente (`lib/mcp/tools/tarefas.ts`), e
 * pelo dono do recurso da ponte (`lib/mcp/dono-do-recurso.ts`), para as três
 * responderem igual. O fragmento é SQL com parâmetro vinculado: o alias da
 * tarefa é `t` e o contato vai no placeholder recebido, nunca interpolado.
 */
export function condicaoDaTarefaDoContato(placeholderDoContato: string): string {
  return `(t.contact_id = ${placeholderDoContato}
        or (t.contact_id is null
            and t.lead_id in (select l.id from crm_leads l
                               where l.organization_id = t.organization_id
                                 and l.contact_id = ${placeholderDoContato})))`;
}
