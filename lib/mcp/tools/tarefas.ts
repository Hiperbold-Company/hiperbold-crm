/**
 * TAREFAS PELO AGENTE DE IA — criar, listar e concluir as tarefas do cliente
 * que o agente está atendendo. Nunca excluir (decisão do dono do produto,
 * 02/12/2026).
 *
 * Origem: `lib/mcp/tools/tarefas.ts` do oficial (`crm_create_task`,
 * `crm_list_tasks`, `crm_update_task`, `crm_delete_task`). O que mudou, e por quê:
 *
 *  - **Só no turno de atendimento.** Os três handlers recusam quando falta
 *    `ctx.contatoDoTurno`, que só o runtime do agente injeta
 *    (`lib/ai/runtime/tools.ts`). A chave de API (integração) continua SEM
 *    tarefas: o fork fechou as tarefas a token de propósito, e o catálogo marca
 *    estas ferramentas `apenasNoTurno` para o `/api/mcp` nem as registrar
 *    (`lib/mcp/server.ts`). A recusa do handler é a segunda barreira.
 *  - **O contato nunca vem do modelo.** Não há `contact_id` no argumento: a
 *    tarefa é do contato do turno. `lead_id`, quando vem, tem de ser negócio
 *    DESSE contato, conferido aqui mesmo (a ponte também confere).
 *  - **A regra de negócio é a da tela.** Criar passa por `criarTarefaInterna`
 *    (o criador compartilhado com automações e follow-up: SQL com organização,
 *    audit `crm_task.created`, linha do tempo do negócio, aviso ao responsável);
 *    o responsável escolhido passa por `conferirResponsavel` (a régua do POST
 *    da tela); concluir dispara `efeitosDaConclusao` (a mesma linha do tempo e a
 *    próxima ocorrência da série que o PATCH da tela dispara).
 *  - **Teto por contato.** O agente não inunda a agenda da equipe: no máximo
 *    `TETO_DE_TAREFAS_DA_IA_POR_CONTATO` tarefas criadas por ele para o mesmo
 *    cliente em `JANELA_DO_TETO_HORAS` horas, contadas no banco
 *    (`source_kind = 'ai_agent'`), para valer entre turnos e entre workers.
 *  - **Concluir, não editar.** `crm_complete_task` só fecha. Reusar o nome
 *    `crm_update_task` com sentido restrito alargaria em silêncio a capacidade
 *    de agentes já configurados no dia em que a edição completa for portada.
 *  - **Lista sem descrição.** A descrição é nota interna da equipe; o modelo
 *    fala com o cliente. Vai só o necessário para o agente saber o que está
 *    combinado e poder concluir.
 *
 * Todo SQL vai pela porta de `lib/db` (o pool NÃO passa por RLS): a organização
 * é filtro explícito em toda consulta.
 */
import { z } from "zod";

import { audit } from "@/lib/audit";
import { instanteDe } from "@/lib/agenda/fuso";
import { fusoDaOrganizacao } from "@/lib/automation/cron-de-data";
import { portaDaAplicacao } from "@/lib/db";
import { podeOperarNoFunil, recusaParaOModelo } from "@/lib/leads/escopo-de-funil";
import { efeitosDaConclusao } from "@/lib/tarefas/conclusao";
import { criarTarefaInterna } from "@/lib/tarefas/criar-tarefa";
import { condicaoDaTarefaDoContato } from "@/lib/tarefas/do-contato";
import { conferirResponsavel } from "@/lib/tarefas/responsavel";
import { SITUACOES_ABERTAS_DA_TAREFA, type PrioridadeDaTarefa } from "@/lib/tarefas/tipos";
import type { TaskSourceKind } from "@/lib/tarefas/vocabulario-de-origem";

import type { McpContext, McpToolDefinition } from "../types";

/** Quantas tarefas o agente cria para o MESMO cliente dentro da janela. */
export const TETO_DE_TAREFAS_DA_IA_POR_CONTATO = 3;
/** A janela do teto, em horas. */
export const JANELA_DO_TETO_HORAS = 24;
/** Quantas tarefas a lista devolve, no máximo. */
export const TETO_DA_LISTA = 20;
/** Até quantos dias à frente o agente pode marcar o prazo. */
export const PRAZO_MAXIMO_DIAS = 366;
/** Prazo só com a data: a tarefa vence neste horário, no fuso da organização. */
export const HORA_PADRAO_DO_PRAZO = 9;
/** Folga para o relógio: um prazo de "agora" não é recusado como passado. */
const FOLGA_DO_PASSADO_MS = 5 * 60_000;

const ORIGEM_DA_IA: TaskSourceKind = "ai_agent";
const PRIORIDADE_DA_IA: PrioridadeDaTarefa = "medium";

/** Data (e hora) de parede, SEM fuso: quem converte é o servidor, no fuso da organização. */
const PRAZO_DE_PAREDE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/;

const SO_NO_ATENDIMENTO =
  "Esta ação só existe durante o atendimento de um cliente pelo agente de IA.";
const NEGOCIO_DE_OUTRO =
  "Este negócio não é do cliente com quem você está falando. Crie a tarefa sem negócio ou com um negócio deste cliente.";
const TAREFA_DE_OUTRO =
  "Esta tarefa não é do cliente com quem você está falando. Use crm_list_tasks para ver as tarefas deste cliente.";

function contatoDoTurnoOuRecusa(ctx: McpContext): string {
  const contato = ctx.contatoDoTurno;
  if (!contato) throw new Error(SO_NO_ATENDIMENTO);
  return contato;
}

/**
 * Converte o prazo de parede que o modelo escreveu no instante, no fuso da
 * organização. O modelo nunca calcula offset: errar o fuso marcaria a tarefa
 * horas fora do combinado com o cliente.
 */
export function instanteDoPrazo(
  texto: string,
  fuso: string,
  agora: Date = new Date(),
): { ok: true; instante: Date } | { ok: false; mensagem: string } {
  const m = PRAZO_DE_PAREDE.exec(texto.trim());
  if (!m) {
    return { ok: false, mensagem: "Prazo inválido. Use AAAA-MM-DD ou AAAA-MM-DDTHH:MM (horário local da empresa)." };
  }
  const [ano, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const hora = m[4] !== undefined ? Number(m[4]) : HORA_PADRAO_DO_PRAZO;
  const minuto = m[5] !== undefined ? Number(m[5]) : 0;
  // Data civil impossível (31/02, 25h) não pode virar outra data em silêncio.
  const civil = new Date(Date.UTC(ano, mes - 1, dia));
  if (
    civil.getUTCFullYear() !== ano ||
    civil.getUTCMonth() !== mes - 1 ||
    civil.getUTCDate() !== dia ||
    hora > 23 ||
    minuto > 59
  ) {
    return { ok: false, mensagem: "Prazo inválido: essa data ou horário não existe." };
  }
  const instante = instanteDe({ ano, mes, dia, hora, minuto }, fuso);
  if (instante.getTime() < agora.getTime() - FOLGA_DO_PASSADO_MS) {
    return { ok: false, mensagem: "O prazo já passou. Escolha uma data e horário futuros." };
  }
  if (instante.getTime() > agora.getTime() + PRAZO_MAXIMO_DIAS * 86_400_000) {
    return { ok: false, mensagem: `O prazo pode ser de no máximo ${PRAZO_MAXIMO_DIAS} dias à frente.` };
  }
  return { ok: true, instante };
}

// ─── crm_create_task ─────────────────────────────────────────────────────────

const createInputShape = {
  title: z
    .string()
    .trim()
    .min(1, "Título é obrigatório")
    .max(160, "Título deve ter no máximo 160 caracteres")
    .describe("O que a equipe precisa fazer, em uma frase curta. Ex.: 'Ligar para confirmar o orçamento'."),
  description: z
    .string()
    .trim()
    .max(1000, "Descrição deve ter no máximo 1000 caracteres")
    .optional()
    .describe("Detalhes curtos para quem vai cumprir a tarefa."),
  due_at: z
    .string()
    .max(16)
    .optional()
    .describe(
      "Prazo no horário LOCAL da empresa, sem fuso: AAAA-MM-DD ou AAAA-MM-DDTHH:MM. Só a data = vence às 09:00. Sem prazo, omita.",
    ),
  lead_id: z
    .string()
    .uuid("lead_id deve ser UUID válido")
    .optional()
    .describe("Negócio DESTE cliente a que a tarefa fica presa (opcional)."),
  assigned_to: z
    .string()
    .uuid("assigned_to deve ser UUID válido")
    .optional()
    .describe("Membro da equipe responsável. Omita para ficar com quem atende a conversa."),
};

export const crmCreateTask: McpToolDefinition<typeof createInputShape> = {
  name: "crm_create_task",
  description:
    "Cria uma tarefa interna para a equipe sobre o cliente desta conversa (ex.: retornar uma ligação, enviar um orçamento), " +
    "com prazo e responsável. A tarefa NÃO é enviada ao cliente. Por padrão o responsável é quem atende a conversa.",
  inputSchema: createInputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const contato = contatoDoTurnoOuRecusa(ctx);
    const db = portaDaAplicacao();

    // 1. O negócio, quando vem, é DESTE contato e de um funil liberado ao agente.
    let negocio: { id: string; owner_user_id: string | null; pipeline_id: string | null } | null = null;
    if (input.lead_id) {
      negocio = await db.queryOne<{ id: string; owner_user_id: string | null; pipeline_id: string | null }>(
        `select id, owner_user_id, pipeline_id
           from crm_leads
          where id = $1 and organization_id = $2 and contact_id = $3
          limit 1`,
        [input.lead_id, ctx.organizationId, contato],
      );
      if (!negocio) throw new Error(NEGOCIO_DE_OUTRO);
      const escopo = podeOperarNoFunil(ctx.funisDoTurno, negocio.pipeline_id);
      if (!escopo.permitido) throw new Error(recusaParaOModelo(escopo) ?? "ação não permitida.");
    }

    // 2. O responsável escolhido passa pela régua da tela.
    if (input.assigned_to) {
      const veredito = await conferirResponsavel(db, ctx.organizationId, input.assigned_to);
      if (veredito === "falha_na_consulta") throw new Error("Erro interno ao conferir o responsável da tarefa.");
      if (veredito === "fora_da_equipe") {
        throw new Error("O responsável informado não faz parte da equipe desta empresa.");
      }
    }

    // 3. O teto: contado no banco, para valer entre turnos e workers.
    const contagem = await db.queryOne<{ total: number | string }>(
      `select count(*)::int as total
         from crm_tasks
        where organization_id = $1
          and contact_id = $2
          and source_kind = $3
          and created_at > now() - make_interval(hours => $4)
        limit 1`,
      [ctx.organizationId, contato, ORIGEM_DA_IA, JANELA_DO_TETO_HORAS],
    );
    if (Number(contagem?.total ?? 0) >= TETO_DE_TAREFAS_DA_IA_POR_CONTATO) {
      throw new Error(
        `Já foram criadas ${TETO_DE_TAREFAS_DA_IA_POR_CONTATO} tarefas para este cliente nas últimas ${JANELA_DO_TETO_HORAS} horas. ` +
          "Não crie outra: avise o cliente que a equipe já foi acionada.",
      );
    }

    // 4. O prazo, no fuso da organização.
    let venceEm: string | null = null;
    if (input.due_at) {
      const org = await db.queryOne<{ timezone: string | null }>(
        "select timezone from organizations where id = $1 limit 1",
        [ctx.organizationId],
      );
      const prazo = instanteDoPrazo(input.due_at, fusoDaOrganizacao(org?.timezone));
      if (!prazo.ok) throw new Error(prazo.mensagem);
      venceEm = prazo.instante.toISOString();
    }

    // 5. O responsável padrão: quem atende a conversa deste cliente; sem ninguém,
    // o dono do negócio; sem os dois, a tarefa fica sem responsável (a tela
    // permite). Recusar aqui mataria o caso comum: conversa só com a IA.
    let responsavel: string | null = input.assigned_to ?? null;
    if (!responsavel) {
      const conversa = await db.queryOne<{ assigned_to_user_id: string | null }>(
        `select assigned_to_user_id
           from conversations
          where organization_id = $1 and contact_id = $2
          order by coalesce(last_message_at, created_at) desc
          limit 1`,
        [ctx.organizationId, contato],
      );
      responsavel = conversa?.assigned_to_user_id ?? negocio?.owner_user_id ?? null;
    }

    const resultado = await criarTarefaInterna(db, {
      organizationId: ctx.organizationId,
      titulo: input.title,
      descricao: input.description ?? null,
      ...(venceEm ? { venceEm } : {}),
      atribuirA: { exato: responsavel },
      prioridade: PRIORIDADE_DA_IA,
      leadId: negocio?.id ?? null,
      contactId: contato,
      origem: "ai_agent:crm_create_task",
      tipoDeOrigem: ORIGEM_DA_IA,
      ator: ctx.actor,
      requestId: ctx.requestId,
      semPrazo: !venceEm,
    });
    if (!resultado.ok) {
      throw new Error(
        resultado.codigo === "titulo_vazio"
          ? "O título da tarefa ficou vazio."
          : "Não consegui criar a tarefa agora. Tente de novo em instantes.",
      );
    }
    return {
      task: {
        id: resultado.tarefa_id,
        title: input.title,
        due_at: venceEm,
        lead_id: negocio?.id ?? null,
        assigned_to: resultado.assigned_to,
        status: "pending",
      },
    };
  },
};

// ─── crm_list_tasks ──────────────────────────────────────────────────────────

const listInputShape = {
  situacao: z
    .enum(["abertas", "concluidas", "todas"])
    .default("abertas")
    .describe("abertas (padrão) = o que ainda pede ação; concluidas; todas."),
  limite: z.number().int().min(1).max(TETO_DA_LISTA).default(10),
};

interface LinhaDaLista {
  id: string;
  title: string;
  due_date: string | null;
  status: string;
  priority: string;
  lead_id: string | null;
  assigned_to: string | null;
}

export const crmListTasks: McpToolDefinition<typeof listInputShape> = {
  name: "crm_list_tasks",
  description:
    "Lista as tarefas internas da equipe sobre o cliente desta conversa (abertas por padrão), com prazo e situação. " +
    "Nunca mostra tarefas de outros clientes.",
  inputSchema: listInputShape,
  category: "read",
  requiresRole: "viewer",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const contato = contatoDoTurnoOuRecusa(ctx);
    const situacao = input.situacao ?? "abertas";
    const limite = Math.min(input.limite ?? 10, TETO_DA_LISTA);

    const parametros: unknown[] = [ctx.organizationId, contato];
    let filtroDaSituacao = "";
    if (situacao === "abertas") {
      parametros.push([...SITUACOES_ABERTAS_DA_TAREFA]);
      filtroDaSituacao = `and t.status = any($${parametros.length}::text[])`;
    } else if (situacao === "concluidas") {
      parametros.push("done");
      filtroDaSituacao = `and t.status = $${parametros.length}`;
    }
    parametros.push(limite);

    const linhas = await portaDaAplicacao().query<LinhaDaLista>(
      `select t.id, t.title, t.due_date, t.status, t.priority, t.lead_id, t.assigned_to
         from crm_tasks t
        where t.organization_id = $1
          and ${condicaoDaTarefaDoContato("$2")}
          ${filtroDaSituacao}
        order by t.due_date asc nulls last, t.created_at desc
        limit $${parametros.length}`,
      parametros,
    );
    return { tasks: linhas, total: linhas.length };
  },
};

// ─── crm_complete_task ───────────────────────────────────────────────────────

const completeInputShape = {
  task_id: z.string().uuid("task_id deve ser UUID válido").describe("A tarefa deste cliente (de crm_list_tasks)."),
};

interface TarefaLida {
  id: string;
  title: string;
  due_date: string | null;
  priority: PrioridadeDaTarefa;
  status: string;
  lead_id: string | null;
  contact_id: string | null;
  recurrence_source_id: string | null;
  pipeline_id: string | null;
}

export const crmCompleteTask: McpToolDefinition<typeof completeInputShape> = {
  name: "crm_complete_task",
  description:
    "Marca como concluída uma tarefa interna do cliente desta conversa, quando o combinado já foi cumprido. " +
    "Não apaga a tarefa e não serve para tarefas de outros clientes.",
  inputSchema: completeInputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const contato = contatoDoTurnoOuRecusa(ctx);
    const db = portaDaAplicacao();

    // Inexistente e de outro cliente têm a MESMA resposta: dizer qual dos dois
    // confirmaria a existência do id a quem está sondando.
    const antes = await db.queryOne<TarefaLida>(
      `select t.id, t.title, t.due_date, t.priority, t.status, t.lead_id, t.contact_id,
              t.recurrence_source_id, l.pipeline_id
         from crm_tasks t
         left join crm_leads l on l.id = t.lead_id and l.organization_id = t.organization_id
        where t.id = $1
          and t.organization_id = $2
          and ${condicaoDaTarefaDoContato("$3")}
        limit 1`,
      [input.task_id, ctx.organizationId, contato],
    );
    if (!antes) throw new Error(TAREFA_DE_OUTRO);

    // Tarefa presa a negócio: o funil do negócio tem de estar liberado ao agente
    // (a ponte declara esta ferramenta `sem_funil`, porque o `lead_id` não vem no
    // argumento — quem julga é este handler, como `crm_set_custom_field`).
    if (antes.lead_id) {
      const escopo = podeOperarNoFunil(ctx.funisDoTurno, antes.pipeline_id);
      if (!escopo.permitido) throw new Error(recusaParaOModelo(escopo) ?? "ação não permitida.");
    }

    if (antes.status === "done") {
      return { task: { id: antes.id, title: antes.title, status: "done" }, ja_estava_concluida: true };
    }
    if (antes.status === "cancelled") {
      throw new Error("Esta tarefa foi cancelada pela equipe e não pode ser concluída pelo agente.");
    }

    // O `status <> 'done'` no WHERE é a idempotência: duas conclusões ao mesmo
    // tempo atualizam uma vez só, e só a que atualizou dispara os efeitos.
    const atualizadas = await db.query<{ id: string }>(
      `update crm_tasks
          set status = 'done'
        where id = $1 and organization_id = $2 and status <> 'done'
        returning id`,
      [antes.id, ctx.organizationId],
    );
    if (atualizadas.length === 0) {
      return { task: { id: antes.id, title: antes.title, status: "done" }, ja_estava_concluida: true };
    }

    await audit({
      organizationId: ctx.organizationId,
      actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
      action: "crm_task.updated",
      resourceType: "crm_tasks",
      resourceId: antes.id,
      requestId: ctx.requestId,
      metadata: { campos: ["status"], status: "done", origem: "ai_agent:crm_complete_task" },
    });

    await efeitosDaConclusao(db, {
      organizationId: ctx.organizationId,
      tarefa: { ...antes, status: "done" },
      antes: { status: antes.status, recurrence_source_id: antes.recurrence_source_id, due_date: antes.due_date },
      actor: ctx.actor,
    });

    return { task: { id: antes.id, title: antes.title, status: "done" }, ja_estava_concluida: false };
  },
};
