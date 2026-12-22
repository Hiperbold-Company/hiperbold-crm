/**
 * A ação `archive_conversation` — ARQUIVA A CONVERSA de quem foi dado como
 * perdido (#5619, origem na Discussion #5587).
 *
 * ─── O problema que ela fecha ──────────────────────────────────────────────
 *
 * O fluxo de silêncio faz o trabalho dele: lembra quem parou de responder e,
 * sem resposta, marca o negócio como perdido. A conversa, porém, continuava
 * aberta e enchia a Fila de contatos que já não podiam virar
 * negócio. O contorno era manual: filtrar pela etiqueta, selecionar tudo,
 * Arquivar em lote, toda semana.
 *
 * ─── Por que uma AÇÃO de automação, e não um efeito escondido ──────────────
 *
 * Quem decide arquivar é uma REGRA escrita na tela — "quando o negócio for
 * perdido → arquivar a conversa". Ela é explícita (aparece no editor), ligável
 * e desligável (pausar a regra basta) e reversível no dado (o botão Reabrir da
 * Inbox continua funcionando). Nada arquiva por conta própria.
 *
 * ─── O caminho é o do BOTÃO, não um UPDATE paralelo ────────────────────────
 *
 * A escrita vai por `fn_service_status(..., 'archived', ...)`: a MESMA porta do
 * botão Arquivar (`app/api/v1/conversations/_handler.ts`). É ela que carimba
 * `service_closed_at`, incrementa a revisão de serviço, fecha o próximo passo da
 * demanda e respeita o lock por contato. Um `UPDATE conversations SET status`
 * aqui criaria um segundo caminho com efeitos diferentes — exatamente o defeito
 * que a porta única existe para impedir.
 *
 * ─── O que ESTA ação NÃO faz ───────────────────────────────────────────────
 *
 * Não mexe no card do funil. A etapa é decisão do fluxo ou do atendente; o
 * cuidado veio escrito na proposta original. E não inventa conversa: sem
 * conversa do contato, a ação é PULADA com o motivo — arquivar "nada" seria
 * anunciar um efeito que não houve.
 *
 * ─── Quais conversas ───────────────────────────────────────────────────────
 *
 * Um contato pode ter uma conversa por número/canal. Sem `conversation_id` no
 * evento, a ação arquiva TODAS as conversas do contato que estão paradas —
 * escolher uma só deixava as outras enchendo a Fila. Nunca arquiva:
 *
 *  - conversa em ATENDIMENTO HUMANO (status `claimed` ou com atendente
 *    atribuído): tirar da tela a conversa que alguém está atendendo é pior que
 *    deixá-la aberta;
 *  - conversa de GRUPO: o grupo não é o cliente do negócio perdido.
 *
 * A entrada de mensagem reabre a conversa arquivada (`fn_service_inbound`,
 * `reopened := c.status in ('closed','resolved','archived')`): se o cliente
 * escrever de novo, ela volta para a Fila.
 *
 * ─── Rastro ────────────────────────────────────────────────────────────────
 *
 * Depois de arquivar, grava `conversation.archived` no `event_log` com o status
 * anterior, o contato, a regra que mandou e `caused_by_rule`. O evento nasce
 * `done` porque é FATO CONSUMADO (não há handler a drenar, como no registro da
 * revogação de turno): o que se quer é o rastro, não uma fila parada. É o que
 * impede a conversa de "sumir sem rastro".
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { registerAction } from "@/lib/automation/actions";
import { STATUS_ENCERRADOS } from "@/lib/inbox/comando-da-conversa";
import type { ActionCtx, ActionResultDetail } from "@/lib/automation/types";
import { logger } from "@/lib/logger";
import { mensagemDeErro } from "./erro-legivel";

const TIPO = "archive_conversation";

/**
 * A ESPERA DO TURNO EM CURSO (oficial #6168).
 *
 * O turno da IA marca o negócio como perdido, o gatilho publica `lead.lost` e a
 * regra roda no dreno, em paralelo ao turno. Arquivar ali sobe a revisão de
 * serviço, a fronteira do turno fica velha e a resposta final é recusada
 * (`StaleServiceBoundaryError`): o cliente fica sem resposta.
 *
 * Enquanto houver job EM CURSO para o contato, `postponeUntil` devolve um
 * instante próximo e o motor devolve o evento para a fila. O recorte é o
 * CONTATO porque `job_queue` não tem coluna de conversa. Falha de leitura NÃO
 * arquiva: o erro sobe e o evento volta pela escada de retry do dreno.
 */
const ESPERA_DO_TURNO = {
  reason: "turno_em_curso",
  explicacao:
    "O agente ainda está atendendo este contato; a conversa é arquivada quando o atendimento dele terminar. Nada foi tentado ainda.",
} as const;

/** Quanto tempo a regra espera antes de rechecar a fila do contato. */
const ESPERA_DO_TURNO_MS = 20_000;

/** As colunas que a decisão precisa — nada de `*` numa ação que fala com o banco. */
type Conversa = {
  id: string;
  organization_id: string;
  contact_id: string;
  status: string;
  assigned_to_user_id: string | null;
  is_group: boolean | null;
  group_chat_id: string | null;
};

const COLUNAS = "id, organization_id, contact_id, status, assigned_to_user_id, is_group, group_chat_id";

/** Teto de conversas de UM contato numa execução (uma por número/canal). */
const MAXIMO_DE_CONVERSAS = 50;

type Motivo = "no_conversation" | "already_archived" | "em_atendimento_humano";

type Alvo = { conversas: Conversa[]; motivo: null } | { conversas: []; motivo: Motivo };

type Admin = SupabaseClient;

/** O id de conversa que o EVENTO já traz, quando traz. */
function conversaDoEvento(ctx: ActionCtx): string | null {
  const doPayload = ctx.event.payload?.conversation_id;
  if (typeof doPayload === "string" && doPayload !== "") return doPayload;
  const doContexto = (ctx.context.conversation as { id?: unknown } | undefined)?.id;
  return typeof doContexto === "string" && doContexto !== "" ? doContexto : null;
}

/**
 * O contato do evento — a mesma precedência que o motor usa para hidratar o
 * contexto (`lead.contact_id`, depois o contato, depois o payload).
 */
function contatoDoEvento(ctx: ActionCtx): string | null {
  const doLead = (ctx.context.lead as { contact_id?: unknown } | undefined)?.contact_id;
  if (typeof doLead === "string" && doLead !== "") return doLead;
  const doContato = (ctx.context.contact as { id?: unknown } | undefined)?.id;
  if (typeof doContato === "string" && doContato !== "") return doContato;
  const doPayload = ctx.event.payload?.contact_id;
  return typeof doPayload === "string" && doPayload !== "" ? doPayload : null;
}

/** Grupo — pela coluna ou pelo id do chat, como `fn_service_inbound` reconhece. */
function ehGrupo(c: Conversa): boolean {
  return c.is_group === true || (c.group_chat_id ?? "").endsWith("@g.us");
}

/**
 * Alguém está atendendo: assumida, ou viva com atendente atribuído. Conversa
 * encerrada (fechada/resolvida) pode guardar o atendente — "a conversa fica com
 * quem atendeu" (`fn_service_inbound`, `keep_owner`) — e isso não é atendimento
 * em curso: a mesma régua de `STATUS_ENCERRADOS` da Fila.
 */
function emAtendimentoHumano(c: Conversa): boolean {
  if (c.status === "claimed") return true;
  return !STATUS_ENCERRADOS.has(c.status) && (c.assigned_to_user_id ?? "") !== "";
}

/** Erro do PostgREST é objeto cru; como `Error`, a mensagem e o código chegam ao dreno e ao recibo. */
function erroDeLeitura(erro: { message: string; code?: string }): Error {
  return Object.assign(new Error(erro.message), { code: erro.code });
}

async function conversaPorId(admin: Admin, org: string, id: string): Promise<Conversa[]> {
  const { data, error } = await admin
    .from("conversations")
    .select(COLUNAS)
    .eq("organization_id", org)
    .eq("id", id)
    .maybeSingle();
  // Falha de leitura não é "sem conversa": o motor registra a falha com o código.
  if (error) throw erroDeLeitura(error);
  return data ? [data as Conversa] : [];
}

async function conversasDoContato(admin: Admin, org: string, contactId: string): Promise<Conversa[]> {
  const { data, error } = await admin
    .from("conversations")
    .select(COLUNAS)
    .eq("organization_id", org)
    .eq("contact_id", contactId)
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(MAXIMO_DE_CONVERSAS);
  if (error) throw erroDeLeitura(error);
  return (data ?? []) as Conversa[];
}

/**
 * O que pode ir para Arquivadas. Sem candidata, o motivo diz POR QUÊ — e o
 * atendimento humano vence o "já arquivada", porque é o que a pessoa precisa
 * saber para entender por que a conversa continua na tela.
 */
function escolher(linhas: Conversa[]): Alvo {
  const doCliente = linhas.filter((c) => !ehGrupo(c));
  if (doCliente.length === 0) return { conversas: [], motivo: "no_conversation" };
  const vivas = doCliente.filter((c) => c.status !== "archived");
  const arquivaveis = vivas.filter((c) => !emAtendimentoHumano(c));
  if (arquivaveis.length > 0) return { conversas: arquivaveis, motivo: null };
  if (vivas.length > 0) return { conversas: [], motivo: "em_atendimento_humano" };
  return { conversas: [], motivo: "already_archived" };
}

async function resolverAlvo(ctx: ActionCtx): Promise<Alvo> {
  const porId = conversaDoEvento(ctx);
  if (porId) return escolher(await conversaPorId(ctx.admin, ctx.organizationId, porId));
  const contato = contatoDoEvento(ctx);
  if (!contato) return { conversas: [], motivo: "no_conversation" };
  return escolher(await conversasDoContato(ctx.admin, ctx.organizationId, contato));
}

/** Há job em curso para este contato? */
async function turnoEmCurso(admin: Admin, org: string, contato: string): Promise<boolean> {
  const { data, error } = await admin
    .from("job_queue")
    .select("id")
    .eq("organization_id", org)
    .eq("contact_id", contato)
    .eq("status", "running")
    .limit(1)
    .maybeSingle();
  if (error) throw erroDeLeitura(error);
  return data !== null;
}

async function postponeUntil(ctx: ActionCtx): Promise<string | null> {
  const alvo = await resolverAlvo(ctx);
  // Nada a arquivar: o `execute` registra o pulo com o motivo, sem espera.
  if (alvo.motivo !== null) return null;
  // As conversas do alvo (até 50) são todas do MESMO contato.
  const contato = alvo.conversas[0]?.contact_id;
  if (!contato || !(await turnoEmCurso(ctx.admin, ctx.organizationId, contato))) return null;
  return new Date(Date.now() + ESPERA_DO_TURNO_MS).toISOString();
}

/** Arquiva UMA conversa pela porta do botão, com rastro e auditoria. `null` = deu certo. */
async function arquivar(ctx: ActionCtx, conversa: Conversa): Promise<string | null> {
  const anterior = conversa.status;
  const { data, error } = await ctx.admin.rpc("fn_service_status", {
    p_org: ctx.organizationId,
    p_conversation: conversa.id,
    p_status: "archived",
    // Sem revisão esperada: a automação não tem a foto que a tela tem, e exigir
    // CAS aqui faria a regra falhar por uma edição concorrente que não muda o
    // desfecho. A porta segue fazendo o lock e as demais checagens.
    p_expected: null,
  });
  if (error) return mensagemDeErro(error);
  const arquivada = data as { status?: string } | null;
  if (arquivada?.status !== "archived") {
    // A RPC não devolveu o estado esperado: não anuncia sucesso nem rastro de um
    // arquivamento que o banco não confirmou.
    return "fn_service_status não confirmou o arquivamento";
  }

  // A MESMA linha de auditoria que o botão Arquivar grava (`_handler.ts`):
  // `conversation.archived` sobre a conversa — com a regra como origem, porque
  // não há pessoa por trás desta mutação.
  await audit({
    action: "conversation.archived",
    organizationId: ctx.organizationId,
    resourceType: "conversation",
    resourceId: conversa.id,
    requestId: ctx.requestId,
    metadata: {
      status: "archived",
      previous_status: anterior,
      origem: "automacao",
      regra_id: ctx.ruleId,
      regra: ctx.ruleName,
    },
  });

  const { error: erroDoRastro } = await ctx.admin.from("event_log").insert({
    organization_id: ctx.organizationId,
    event_type: "conversation.archived",
    entity_kind: "conversation",
    entity_id: conversa.id,
    // Fato consumado: não há handler a drenar (mesmo critério do registro de
    // revogação de turno). Sem `done`, o rastro ficaria pendente para sempre.
    status: "done",
    payload: {
      conversation_id: conversa.id,
      contact_id: conversa.contact_id,
      previous_status: anterior,
      status: "archived",
      origem: "automacao",
    },
    metadata: {
      caused_by_rule: ctx.ruleId,
      rule_name: ctx.ruleName,
      action: TIPO,
    },
  });
  if (erroDoRastro) {
    // A conversa FOI arquivada; esconder a falha do rastro seria a mesma classe
    // de defeito que a issue pede para evitar. O run mostra o motivo.
    logger.warn("[automation.archive_conversation] conversa arquivada sem rastro no event_log", {
      organization_id: ctx.organizationId,
      conversation_id: conversa.id,
      rule_id: ctx.ruleId,
      error: erroDoRastro.message,
    });
    return "conversa arquivada, mas o rastro no event_log falhou";
  }
  return null;
}

async function execute(ctx: ActionCtx, _config: Record<string, unknown>): Promise<ActionResultDetail> {
  const alvo = await resolverAlvo(ctx);
  if (alvo.motivo !== null) {
    // Literais (e não `alvo.motivo`) para a guarda `motivo-de-parada-tem-frase`
    // enxergar cada código e cobrar a frase na aba Atividade.
    if (alvo.motivo === "already_archived") {
      return { type: TIPO, status: "skipped", detail: { reason: "already_archived" } };
    }
    if (alvo.motivo === "em_atendimento_humano") {
      return { type: TIPO, status: "skipped", detail: { reason: "em_atendimento_humano" } };
    }
    return { type: TIPO, status: "skipped", detail: { reason: "no_conversation" } };
  }

  const arquivadas: string[] = [];
  const falhas: string[] = [];
  for (const conversa of alvo.conversas) {
    const erro = await arquivar(ctx, conversa);
    if (erro === null) arquivadas.push(conversa.id);
    else falhas.push(erro);
  }

  if (falhas.length > 0) {
    return {
      type: TIPO,
      status: "failed",
      error:
        arquivadas.length > 0
          ? `${arquivadas.length} de ${alvo.conversas.length} conversas arquivadas; ${falhas[0]}`
          : falhas[0]!,
      detail: { conversation_ids: arquivadas },
    };
  }

  return {
    type: TIPO,
    status: "success",
    detail: { conversation_ids: arquivadas },
  };
}

registerAction({ type: TIPO, postponeUntil, espera: ESPERA_DO_TURNO, execute });
