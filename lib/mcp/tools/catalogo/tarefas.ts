import { declararTools } from "./tipos";

/**
 * Tarefas da equipe pelo agente de IA (decisão do dono, 02/12/2026): criar,
 * listar e concluir as do cliente que o agente atende. Excluir não entra.
 * `apenasNoTurno`: a chave de API (integração) não as recebe — ver
 * `lib/mcp/tools/tarefas.ts`.
 */
export const TOOLS_TAREFAS = declararTools([
  {
    name: "crm_create_task",
    category: "write",
    rotulo: "Criar tarefa para a equipe",
    explicacao:
      "Cria uma tarefa interna sobre o cliente desta conversa, como retornar uma ligação ou enviar um orçamento, com prazo. A tarefa não é enviada ao cliente e fica com quem atende a conversa (ou com o dono do negócio).",
    oQueToca: "Tarefas da equipe",
    risco: "atencao",
    pacotes: ["escalar"],
    apenasNoTurno: true,
  },
  {
    name: "crm_list_tasks",
    category: "read",
    rotulo: "Ver tarefas que a IA criou",
    explicacao:
      "Consulta as tarefas que o próprio agente criou para o cliente desta conversa, com prazo e situação, para saber o que já está combinado. Não mostra as tarefas da equipe nem as de outros clientes.",
    oQueToca: "Tarefas da equipe",
    risco: "seguro",
    pacotes: ["escalar"],
    apenasNoTurno: true,
  },
  {
    name: "crm_complete_task",
    category: "write",
    rotulo: "Concluir tarefa que a IA criou",
    explicacao:
      "Marca como concluída uma tarefa que o próprio agente criou para o cliente desta conversa, quando o combinado já foi cumprido. Não conclui tarefas da equipe nem de outros clientes e não apaga nada.",
    oQueToca: "Tarefas da equipe",
    risco: "atencao",
    pacotes: ["escalar"],
    apenasNoTurno: true,
  },
]);
