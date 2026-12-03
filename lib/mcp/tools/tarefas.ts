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
 *    concluir dispara `efeitosDaConclusao` (a mesma linha do tempo e a
 *    próxima ocorrência da série que o PATCH da tela dispara).
 *  - **Teto por contato.** O agente não inunda a agenda da equipe: no máximo
 *    `TETO_DE_TAREFAS_DA_IA_POR_CONTATO` tarefas criadas por ele para o mesmo
 *    cliente em `JANELA_DO_TETO_HORAS` horas, contadas no banco
 *    (`source_kind = 'ai_agent'`), para valer entre turnos e entre workers.
 *  - **Concluir, não editar.** `crm_complete_task` só fecha. Reusar o nome
 *    `crm_update_task` com sentido restrito alargaria em silêncio a capacidade
 *    de agentes já configurados no dia em que a edição completa for portada.
 *  - **Só as tarefas que o agente criou.** Listar e concluir alcançam apenas
 *    `source_kind = 'ai_agent'` do contato do turno: a tarefa da equipe é nota
 *    interna e decisão de gente (achado do auditor, 02/12). O responsável não
 *    é escolhido pelo modelo nem devolvido a ele.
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
import { emTransacao, portaDaAplicacao } from "@/lib/db";
import { podeOperarNoFunil, recusaParaOModelo } from "@/lib/leads/escopo-de-funil";
import { efeitosDaConclusao } from "@/lib/tarefas/conclusao";
import { criarTarefaInterna } from "@/lib/tarefas/criar-tarefa";
import { condicaoDaTarefaDoContato } from "@/lib/tarefas/do-contato";
import { SITUACOES_ABERTAS_DA_TAREFA, type PrioridadeDaTarefa } from "@/lib/tarefas/tipos";
import type { TaskSourceKind } from "@/lib/tarefas/vocabulario-de-origem";

import type { McpContext, McpToolDefinition } from "../types";

/** Quantas tarefas o agente cria para o MESMO cliente dentro da janela. */
export const TETO_DE_TAREFAS_DA_IA_POR_CONTATO = 3;
/** Quantas tarefas o agente cria na ORGANIZAÇÃO inteira por hora (todos os clientes somados). */
export const TETO_DE_TAREFAS_DA_IA_POR_ORGANIZACAO_HORA = 60;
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
  // Sem `assigned_to`: o responsável é sempre resolvido no servidor (quem
  // atende a conversa → dono do negócio → sem responsável). Deixar o modelo
  // escolher um uuid de pessoa é dar a ele a agenda de quem ele quiser.
};

export const crmCreateTask: McpToolDefinition<typeof createInputShape> = {
  name: "crm_create_task",
  description:
    "Cria uma tarefa interna para a equipe sobre o cliente desta conversa (ex.: retornar uma ligação, enviar um orçamento), " +
    "com prazo. A tarefa NÃO é enviada ao cliente. O responsável é quem atende a conversa (ou o dono do negócio).",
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

    // 2. O prazo, no fuso da organização.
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

    // 3. O responsável: quem atende a conversa deste cliente; sem ninguém, o
    // dono do negócio; sem os dois, a tarefa fica sem responsável (a tela
    // permite). Recusar aqui mataria o caso comum: conversa só com a IA.
    let responsavel: string | null = null;
    {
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

    // 4. Os tetos e o INSERT numa transação só, sob uma trava da ORGANIZAÇÃO
    // (`pg_advisory_xact_lock`): duas criações em paralelo não leem a mesma
    // contagem antes de gravar. A trava é por organização porque ela segura os
    // dois tetos de uma vez; o volume de tarefas da IA é baixo.
    const resultado = await emTransacao(async (tx) => {
      await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `crm_tasks:ai_agent:${ctx.organizationId}`,
      ]);
      const contagem = await tx.queryOne<{ do_contato: number | string; da_organizacao: number | string }>(
        `select count(*) filter (where contact_id = $2
                                  and created_at > now() - make_interval(hours => $4))::int as do_contato,
                count(*) filter (where created_at > now() - interval '1 hour')::int as da_organizacao
           from crm_tasks
          where organization_id = $1
            and source_kind = $3
            and created_at > now() - make_interval(hours => greatest($4, 1))
          limit 1`,
        [ctx.organizationId, contato, ORIGEM_DA_IA, JANELA_DO_TETO_HORAS],
      );
      if (Number(contagem?.do_contato ?? 0) >= TETO_DE_TAREFAS_DA_IA_POR_CONTATO) {
        throw new Error(
          `Já foram criadas ${TETO_DE_TAREFAS_DA_IA_POR_CONTATO} tarefas para este cliente nas últimas ${JANELA_DO_TETO_HORAS} horas. ` +
            "Não crie outra: avise o cliente que a equipe já foi acionada.",
        );
      }
      if (Number(contagem?.da_organizacao ?? 0) >= TETO_DE_TAREFAS_DA_IA_POR_ORGANIZACAO_HORA) {
        throw new Error(
          `O agente já criou ${TETO_DE_TAREFAS_DA_IA_POR_ORGANIZACAO_HORA} tarefas nesta empresa na última hora. ` +
            "Não crie outra agora: avise o cliente que a equipe vai retornar.",
        );
      }
      return criarTarefaInterna(tx, {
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
      // O push sai DEPOIS do commit: dentro da transação ele seguraria a trava
      // da organização pelo tempo da rede.
      adiarPush: true,
      });
    });
    if (resultado.ok) await resultado.enviarPush?.();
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
}

export const crmListTasks: McpToolDefinition<typeof listInputShape> = {
  name: "crm_list_tasks",
  description:
    "Lista as tarefas que VOCÊ (o agente) criou para o cliente desta conversa (abertas por padrão), com prazo e situação. " +
    "Não mostra as tarefas da equipe nem as de outros clientes.",
  inputSchema: listInputShape,
  category: "read",
  requiresRole: "viewer",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const contato = contatoDoTurnoOuRecusa(ctx);
    const situacao = input.situacao ?? "abertas";
    const limite = Math.min(input.limite ?? 10, TETO_DA_LISTA);

    // Só as que o agente criou (`source_kind = 'ai_agent'`): o título de uma
    // tarefa da equipe é nota interna ("Cobrar boleto atrasado") e não vai ao
    // modelo que fala com o cliente. Sem `assigned_to`: o id de quem cuida da
    // tarefa não serve à conversa.
    const parametros: unknown[] = [ctx.organizationId, contato, ORIGEM_DA_IA];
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
      `select t.id, t.title, t.due_date, t.status, t.priority, t.lead_id
         from crm_tasks t
        where t.organization_id = $1
          and t.source_kind = $3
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
  task_id: z.string().uuid("task_id deve ser UUID válido").describe("Uma tarefa que você criou para este cliente (de crm_list_tasks)."),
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
  source_kind: string | null;
}

/** Recusa para tarefa do cliente que a EQUIPE criou: o agente só fecha as dele. */
const TAREFA_DA_EQUIPE =
  "Esta tarefa é da equipe, não sua: você só conclui as tarefas que você mesmo criou. " +
  "Não diga ao cliente que ela foi concluída; avise a equipe (ou registre o que o cliente disse) em vez de concluir.";

export const crmCompleteTask: McpToolDefinition<typeof completeInputShape> = {
  name: "crm_complete_task",
  description:
    "Marca como concluída uma tarefa que VOCÊ (o agente) criou para o cliente desta conversa, quando o combinado já foi cumprido. " +
    "Não conclui tarefas da equipe nem de outros clientes, e não apaga nada.",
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
              t.recurrence_source_id, t.source_kind, l.pipeline_id
         from crm_tasks t
         left join crm_leads l on l.id = t.lead_id and l.organization_id = t.organization_id
        where t.id = $1
          and t.organization_id = $2
          and ${condicaoDaTarefaDoContato("$3")}
        limit 1`,
      [input.task_id, ctx.organizationId, contato],
    );
    if (!antes) throw new Error(TAREFA_DE_OUTRO);
    // Só a tarefa que o próprio agente criou. A da equipe ("Cobrar boleto
    // atrasado") não fecha porque o cliente disse "já paguei": quem confere é
    // gente. A mesma condição volta no UPDATE.
    if (antes.source_kind !== ORIGEM_DA_IA) throw new Error(TAREFA_DA_EQUIPE);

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

    // A situação ABERTA e a origem no WHERE: duas conclusões ao mesmo tempo
    // atualizam uma vez só (só a que atualizou dispara os efeitos), e a tarefa
    // cancelada pela equipe entre a leitura e a escrita não vira concluída.
    const atualizadas = await db.query<{ id: string }>(
      `update crm_tasks
          set status = 'done'
        where id = $1 and organization_id = $2
          and source_kind = $3
          and status = any($4::text[])
        returning id`,
      [antes.id, ctx.organizationId, ORIGEM_DA_IA, [...SITUACOES_ABERTAS_DA_TAREFA]],
    );
    if (atualizadas.length === 0) {
      const agora = await db.queryOne<{ status: string }>(
        "select status from crm_tasks where id = $1 and organization_id = $2 limit 1",
        [antes.id, ctx.organizationId],
      );
      if (agora?.status === "done") {
        return { task: { id: antes.id, title: antes.title, status: "done" }, ja_estava_concluida: true };
      }
      throw new Error("Esta tarefa mudou de situação agora há pouco (a equipe pode ter cancelado). Não a dê por concluída.");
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
