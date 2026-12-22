import type { EventHandler, EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { marcaDaSaida } from "@/lib/branding/saida";
import { canalDoEventoDesativado } from "@/lib/channels/desativado";
import { createAdminClient } from "@/lib/supabase/admin";
import { NOTIFY_KINDS } from "./kinds";
import { corpoDoAvisoDeMensagem, marcaDaOrganizacaoNoPush, montarPayloadDeInbound, truncar } from "./push_payload";
import { enviarPushAoUsuario, enviarPushAQuemVeAConversa, enviarPushDaOrg } from "./web_push";
import { carregarDestinatariosDaMensagem, type DestinatariosDaMensagem } from "./destinatarios-da-mensagem";
import { logger } from "@/lib/logger";
import { vapidPronto } from "./vapid";
import { organizacaoDoPush, pushDoAvisoDaCentral } from "./push-dos-avisos";
import {
  escopoDeQuemRecebe,
  ganhosDeHoje,
  inicioDoDia,
  linhaDoDia,
  tituloComValor,
  valorDoNegocio,
} from "./push-de-venda";
import { traduzir } from "@/lib/i18n/dicionario";
import type { PushPayload } from "./push_payload";
import type { NotifyCategory } from "./prefs";
import { rotuloDoContato, SEM_NOME } from "@/lib/contacts/rotulo-do-contato";
import { caminhoDeAvatarDaOrganizacao } from "@/lib/contacts/avatar-manual";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { avisoAindaVale, destinatariosDoAviso, destinoDaTarefa } from "@/lib/tarefas/aviso-de-vencimento";
import type { Tarefa } from "@/lib/tarefas/tipos";

export const WEB_PUSH_INBOUND_KEY = "web-push-inbound.v1";

/** Corpo do aviso de mensagem a partir do evento (`body_preview` + `type`). */
function corpoDoEvento(row: EventRow): { body: string; corpoSemPrevia: string } {
  const previa = typeof row.payload.body_preview === "string" ? row.payload.body_preview : null;
  const tipo = typeof row.payload.type === "string" ? row.payload.type : "text";
  return corpoDoAvisoDeMensagem(tipo, previa);
}

async function handleInbound(row: EventRow): Promise<HandlerResult> {
  // Canal DESATIVADO (#2329): a lei do #2318 vale nos dois sentidos — o canal
  // desligado não acorda a IA e também não enche o bolso de quem está de
  // plantão com uma conversa que a inbox nem mostra. Mesma ida de
  // `channel_session_id` que o payload do `fn_emit_message_event` já traz.
  if (await canalDoEventoDesativado(createAdminClient(), row.organization_id, row.payload)) {
    return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "canal_desativado" };
  }
  const conversationId =
    (typeof row.payload.conversation_id === "string" ? row.payload.conversation_id : null) ?? null;
  // Sem conversa não há como saber quem pode vê-la: ninguém recebe.
  if (!conversationId) {
    return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "sem_conversa" };
  }
  const contactId = typeof row.payload.contact_id === "string" ? row.payload.contact_id : null;
  // Decidido antes de montar o payload: conversa que a IA conduz não avisa a
  // ninguém, e então nem nome nem foto do contato precisam ser lidos.
  const destino = await destinatariosDoInbound(row.organization_id, conversationId, contactId);
  if (destino.tipo === "ninguem") {
    return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "ia_conduz" };
  }
  const { body, corpoSemPrevia } = corpoDoEvento(row);

  const marca = await marcaDaSaida(row.organization_id, { semMemo: true });
  let contactName: string | null = null;
  let icon: string | null = null;
  if (contactId) {
    const admin = createAdminClient();
    const { data } = await admin
      .from("contacts")
      .select("display_name, name, phone_number, avatar_storage_path, is_anonymized, is_personal")
      .eq("id", contactId)
      .eq("organization_id", row.organization_id)
      .maybeSingle();
    const c = data as {
      display_name?: string | null;
      name?: string | null;
      phone_number?: string | null;
      avatar_storage_path?: string | null;
      is_anonymized?: boolean | null;
      is_personal?: boolean | null;
    } | null;
    // Pessoal não empurra nada no bolso (spec 21, etapa 10, caminho 3): sem push.
    if (c?.is_personal === true) {
      return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "contato_pessoal" };
    }
    // A cadeia CANÔNICA, e não a de dois campos remontada aqui: aquela deixava
    // passar o identificador técnico do WhatsApp — a notificação chegaria à tela
    // de bloqueio do celular escrita "Contato 543134@lid". `rotuloDoContato`
    // recusa identificador, cai para o telefone formatado, e só então desiste.
    //
    // (A varredura de `rotulo-do-contato.test.ts` lê o arquivo INTEIRO, comentário
    // incluído — por isso a cadeia proibida não é escrita nem aqui em prosa.)
    //
    // `SEM_NOME` volta a `null` de propósito: o payload já tem um desfecho
    // melhor para "não sei o nome" (`"Nova mensagem"`, em push_payload.ts), e
    // trocá-lo por "Sem nome" pioraria o título sem ninguém pedir.
    const rotulo = rotuloDoContato(c);
    contactName = rotulo === SEM_NOME ? null : rotulo;
    // A mesma cerca da rota do avatar: só assina o caminho que pertence a ESTE
    // contato desta organização. Um caminho gravado errado (de outra org) não
    // vira URL assinada na tela de bloqueio de ninguém.
    if (
      c &&
      !c.is_anonymized &&
      caminhoDeAvatarDaOrganizacao(c.avatar_storage_path, row.organization_id, contactId)
    ) {
      const { data: signed } = await admin.storage
        .from("whatsapp-media")
        .createSignedUrl(c.avatar_storage_path, 300);
      icon = signed?.signedUrl ?? null;
    }
  }
  const payload = montarPayloadDeInbound({
    // A marca só entra no título quando é a da ORGANIZAÇÃO: é o que distingue
    // dois pushs iguais de empresas diferentes no mesmo aparelho.
    brand: marcaDaOrganizacaoNoPush(marca),
    conversationId,
    preview: body,
    contactName,
    icon,
    corpoSemPrevia,
  });
  // Quem DEVE ser avisado (`destino`) nunca alarga quem PODE ver: nome e prévia
  // só saem para quem a RLS de `conversations` deixaria abrir a conversa.
  const soUsuarios = destino.tipo === "restrito" ? destino.userIds : undefined;
  const { sent } = await enviarPushAQuemVeAConversa(
    row.organization_id,
    conversationId,
    payload,
    soUsuarios,
    undefined,
    "message",
  );
  const detail = soUsuarios ? `sent:${sent};restrito:${soUsuarios.length}` : `sent:${sent}`;
  return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "ok", detail };
}

/**
 * Para quem vai o push da mensagem recebida — regra em
 * `./destinatarios-da-mensagem.ts` (responsável + admins, ninguém quando a IA
 * conduz, quem está de plantão, ou todos).
 *
 * Falha de leitura cai para "todos", de propósito: era o comportamento antes
 * da regra, e um aviso a mais é um incômodo, enquanto um aviso a menos é
 * cliente sem resposta. O evento também não é reprocessado por isso — repetir
 * o handler mandaria o push duas vezes a quem já recebeu.
 */
async function destinatariosDoInbound(
  organizationId: string,
  conversationId: string,
  contactId: string | null,
): Promise<DestinatariosDaMensagem> {
  try {
    const destino = await carregarDestinatariosDaMensagem(
      createAdminClient(),
      organizationId,
      conversationId,
      contactId,
    );
    return destino ?? { tipo: "todos" };
  } catch (err) {
    logger.warn("push_inbound_destinatarios_falhou", {
      organization_id: organizationId,
      conversation_id: conversationId,
      detail: err instanceof Error ? err.message : String(err),
    });
    return { tipo: "todos" };
  }
}

/**
 * `message.group_received` — MESMO payload de `message.received` (a
 * conversa é a do GRUPO ligado, o "contato" é o placeholder de
 * `kind='whatsapp_group'`), mas nunca a cópia do 1:1: não busca nome/avatar de
 * contato (a IA não serve grupos, e a Task 8 não abre exceção só para a
 * notificação), não cria nem roteia nada — só avisa o atendente que o grupo
 * está falando. Título fixo, no idioma da organização.
 *
 * Quem recebe é a mesma régua do 1:1: só quem pode ver a conversa do grupo.
 */
async function handleGroupInbound(row: EventRow): Promise<HandlerResult> {
  // Canal DESATIVADO (#2329): a mesma régua de `handleInbound` — a inbox
  // esconde o grupo do canal pausado também, e o payload é o mesmo.
  if (await canalDoEventoDesativado(createAdminClient(), row.organization_id, row.payload)) {
    return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "canal_desativado" };
  }
  const conversationId = typeof row.payload.conversation_id === "string" ? row.payload.conversation_id : null;
  if (!conversationId) {
    return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "sem_conversa" };
  }
  const { body, corpoSemPrevia } = corpoDoEvento(row);
  const { idioma } = await organizacaoDoPush(createAdminClient(), row.organization_id);

  const payload: PushPayload = {
    title: traduzir("Nova mensagem no grupo", idioma),
    body,
    corpoSemPrevia,
    tag: `${NOTIFY_KINDS.message_inbound.tagPrefix}:${conversationId}`,
    href: `/app/inbox?id=${conversationId}`,
  };
  const { sent } = await enviarPushAQuemVeAConversa(
    row.organization_id,
    conversationId,
    payload,
    undefined,
    undefined,
    "message",
  );
  return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "ok", detail: `sent:${sent}` };
}

/** Os avisos da Central que pedem gente — ver `./push-dos-avisos.ts`. */
async function handleAvisoQuePedeGente(row: EventRow): Promise<HandlerResult> {
  const id = typeof row.payload.item_id === "string" ? row.payload.item_id : row.entity_id;
  if (!id) return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "sem_alvo" };
  const aviso = await pushDoAvisoDaCentral(createAdminClient(), row.organization_id, id);
  if (aviso === null) {
    return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "aviso_fora_do_celular" };
  }
  const { sent } = await enviarPushDaOrg(row.organization_id, aviso.payload, aviso.para);
  return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "ok", detail: `sent:${sent}` };
}

async function leadBits(organizationId: string, leadId: string): Promise<{
  title: string;
  ownerUserId: string | null;
  pipelineId: string | null;
  valor: ReturnType<typeof valorDoNegocio>;
}> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("crm_leads")
    .select("title, owner_user_id, pipeline_id, value_cents, currency")
    .eq("id", leadId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  const row = data as {
    title?: string | null;
    owner_user_id?: string | null;
    pipeline_id?: string | null;
    value_cents?: number | null;
    currency?: string | null;
  } | null;
  return {
    title: row?.title?.trim() || "Lead",
    ownerUserId: row?.owner_user_id ?? null,
    pipelineId: row?.pipeline_id ?? null,
    valor: valorDoNegocio(row),
  };
}

/**
 * Janela em que uma atividade `lead_owner_assumed` do próprio destinatário vale como
 * "ele acabou de assumir ao mover". Larga o bastante para a fila de eventos
 * (`event_log` é drenado depois da requisição) e curta o bastante para não engolir
 * uma atribuição legítima feita por outra pessoa em seguida.
 */
export const JANELA_AUTO_ATRIBUICAO_S = 120;

/**
 * O próprio destinatário acabou de assumir este negócio ao movê-lo? O push de
 * "Lead atribuído a você" é para quem recebeu o negócio de OUTRO; quem assumiu ao
 * mover é o autor, e o aviso seria ruído. Responde pela atividade que a mesma
 * operação grava (`lead_owner_assumed`), sem mexer no gatilho SQL: o gatilho
 * `lead.assigned` não sabe quem agiu, e dá-lo a saber custaria uma migration para
 * um aviso que o consumidor já consegue decidir.
 */
async function assumiuAoMoverAgora(
  organizationId: string,
  leadId: string,
  userId: string,
): Promise<boolean> {
  const desde = new Date(Date.now() - JANELA_AUTO_ATRIBUICAO_S * 1000).toISOString();
  const { data, error } = await createAdminClient()
    .from("crm_lead_activities")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("lead_id", leadId)
    .eq("type", "lead_owner_assumed")
    .eq("performed_by_user_id", userId)
    .gte("created_at", desde)
    .limit(1);
  // Falha de leitura NÃO silencia o aviso: perder um aviso devido é pior que um a mais.
  return !error && (data?.length ?? 0) > 0;
}

function hrefDoLead(pipelineId: string | null): string {
  return pipelineId ? `/app/pipelines/${pipelineId}` : "/app/kanban";
}

/**
 * `categoria` é a linha da tela de Notificações que a pessoa pode desligar
 * (`push_por_categoria`); sem ela, o aviso sai sempre (o da automação).
 */
async function enviarParaUsuario(
  organizationId: string,
  userId: string | null,
  payload: PushPayload,
  categoria?: NotifyCategory,
): Promise<HandlerResult> {
  if (!userId) {
    return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "sem_destinatario" };
  }
  const { sent } = await enviarPushAoUsuario(organizationId, userId, payload, categoria);
  return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "ok", detail: `sent:${sent}` };
}

/**
 * A tarefa venceu (`crm_task.due`, cron `tarefas-vencidas`, migration 0980): o
 * push vai a quem criou e ao responsável, uma vez cada. A tarefa é relida do
 * banco (o evento leva só ids) e o aviso é descartado se, entre o cron e a
 * drenagem, ela foi concluída ou remarcada — `avisoAindaVale`.
 */
async function handleTarefaVencida(row: EventRow): Promise<HandlerResult> {
  const taskId = typeof row.payload.task_id === "string" ? row.payload.task_id : row.entity_id;
  if (!taskId) return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "sem_tarefa" };
  const admin = createAdminClient();
  // ⚠️ Organização junto do id: o client é service-role e ignora RLS.
  const { data } = await admin
    .from("crm_tasks")
    .select("id, title, status, due_date, lead_id, created_by, assigned_to")
    .eq("organization_id", row.organization_id)
    .eq("id", taskId)
    .maybeSingle();
  const tarefa = data as Pick<
    Tarefa,
    "id" | "title" | "status" | "due_date" | "lead_id" | "created_by" | "assigned_to"
  > | null;
  if (!tarefa) return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "tarefa_sumiu" };
  const prazoDoEvento = typeof row.payload.due_date === "string" ? row.payload.due_date : null;
  if (!avisoAindaVale(tarefa, prazoDoEvento)) {
    return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "tarefa_encerrada_ou_remarcada" };
  }
  const destinatarios = destinatariosDoAviso(tarefa);
  if (destinatarios.length === 0) {
    return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "sem_destinatario" };
  }
  const [lead, org] = await Promise.all([
    tarefa.lead_id ? leadBits(row.organization_id, tarefa.lead_id) : Promise.resolve(null),
    admin.from("organizations").select("locale").eq("id", row.organization_id).maybeSingle(),
  ]);
  // Ninguém está logado quando o push sai: o idioma é o da organização.
  const idioma = normalizarIdioma((org.data as { locale?: string | null } | null)?.locale ?? null);
  const payload: PushPayload = {
    title: traduzir("Hora da tarefa", idioma),
    // Só o título da tarefa, nunca o nome do negócio: o responsável pode não
    // enxergar aquele negócio (visibilidade por atendente, 0939), e o push sai
    // pela chave de serviço, sem RLS. O título ele recebeu de quem criou.
    body: truncar(tarefa.title),
    tag: `task-due:${tarefa.id}`,
    href: destinoDaTarefa(tarefa.lead_id, lead?.pipelineId ?? null),
  };
  let enviados = 0;
  for (const userId of destinatarios) {
    const { sent } = await enviarPushAoUsuario(row.organization_id, userId, payload, "task_due");
    enviados += sent;
  }
  return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "ok", detail: `sent:${enviados}` };
}

export const webPushInboundHandler: EventHandler = {
  key: WEB_PUSH_INBOUND_KEY,
  naOrgParada: "pula",
  events: [
    "message.received",
    "message.group_received",
    "lead.assigned",
    "lead.won",
    "lead.lost",
    "user.mentioned",
    // Os avisos que pedem gente (migration 0442) — ver `./push-dos-avisos.ts`.
    "central.aviso_criado",
    // A tarefa venceu (migration 0980) — ver `handleTarefaVencida`.
    "crm_task.due",
    // O bloco "Avisar a equipe" das Automações (0986) — `lib/automacoes/efeitos`.
    "automacao.aviso",
  ],
  async handle(row): Promise<HandlerResult> {
    if (!vapidPronto()) {
      return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "vapid_ausente" };
    }
    if (row.event_type === "message.received") return handleInbound(row);
    if (row.event_type === "message.group_received") return handleGroupInbound(row);
    if (row.event_type === "central.aviso_criado") return handleAvisoQuePedeGente(row);
    if (row.event_type === "crm_task.due") return handleTarefaVencida(row);
    if (row.event_type === "automacao.aviso") {
      const toUserId = typeof row.payload.to_user_id === "string" ? row.payload.to_user_id : null;
      const corpo = typeof row.payload.body === "string" ? row.payload.body : "Aviso de automação";
      return enviarParaUsuario(row.organization_id, toUserId, {
        title: "Aviso de automação",
        body: truncar(corpo),
        tag: `automacao:${row.id}`,
        href: "/app/automacoes",
      });
    }

    // Os títulos saem no idioma da ORGANIZAÇÃO: ninguém está logado quando o
    // push sai. O fuso diz onde começa o "hoje" da soma dos ganhos.
    const { idioma, fuso, visibilidade } = await organizacaoDoPush(createAdminClient(), row.organization_id);

    if (row.event_type === "user.mentioned") {
      const toUserId = typeof row.payload.to_user_id === "string" ? row.payload.to_user_id : null;
      const conversationId =
        typeof row.payload.conversation_id === "string" ? row.payload.conversation_id : null;
      if (!toUserId) {
        return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "sem_destinatario" };
      }
      // Sem conversa não há como saber se o mencionado pode vê-la: ninguém recebe.
      if (!conversationId) {
        return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "sem_conversa" };
      }
      const titulo = traduzir("Você foi mencionado", idioma);
      const preview = typeof row.payload.body_preview === "string" ? row.payload.body_preview : titulo;
      // Mencionado que não pode ver a conversa não recebe aviso nenhum — nem sem
      // prévia: tag e link já apontam a conversa. É o que o sino dentro do app
      // já faz (a nota chega pela RLS de `conversation_notes`).
      const { sent } = await enviarPushAQuemVeAConversa(
        row.organization_id,
        conversationId,
        // Sem corpo sem prévia: o texto da nota é conteúdo.
        {
          title: titulo,
          body: truncar(preview),
          tag: `${NOTIFY_KINDS.mention.tagPrefix}:${conversationId}`,
          href: `/app/inbox/${conversationId}`,
        },
        [toUserId],
        undefined,
        "mention",
      );
      return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "ok", detail: `sent:${sent}` };
    }

    const leadId =
      (typeof row.payload.lead_id === "string" ? row.payload.lead_id : null) ??
      (typeof row.entity_id === "string" ? row.entity_id : null);
    if (!leadId) {
      return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "sem_lead" };
    }
    const lead = await leadBits(row.organization_id, leadId);
    const href = hrefDoLead(lead.pipelineId);

    if (row.event_type === "lead.assigned") {
      const toUserId = typeof row.payload.to_user_id === "string" ? row.payload.to_user_id : lead.ownerUserId;
      if (toUserId && (await assumiuAoMoverAgora(row.organization_id, leadId, toUserId))) {
        return { consumer_key: WEB_PUSH_INBOUND_KEY, status: "skipped", detail: "auto_atribuicao" };
      }
      return enviarParaUsuario(row.organization_id, toUserId, {
        title: traduzir("Lead atribuído a você", idioma),
        body: truncar(lead.title),
        corpoSemPrevia: truncar(lead.title),
        tag: `${NOTIFY_KINDS.lead_assigned.tagPrefix}:${leadId}`,
        href,
      }, "lead_assigned");
    }
    if (row.event_type === "lead.won") {
      // O valor do negócio no título e, no corpo, ao lado de quem ganhou,
      // quantos ganhos o dia já tem e a soma deles na mesma moeda
      // (`./push-de-venda.ts`). Só lê o dia quando há alguém para receber, e só
      // os ganhos que ESSA pessoa veria na tela (o papel dela e o
      // `visibility_mode`). O valor do próprio negócio entra: o dono o vê.
      const moeda = lead.valor?.moeda ?? null;
      const admin = createAdminClient();
      const hoje = lead.ownerUserId
        ? await ganhosDeHoje(
            admin,
            row.organization_id,
            moeda,
            inicioDoDia(new Date(), fuso),
            await escopoDeQuemRecebe(admin, row.organization_id, lead.ownerUserId, visibilidade),
          )
        : null;
      const dia = linhaDoDia(traduzir("Ganhos hoje: {quantidade}", idioma), hoje, moeda);
      return enviarParaUsuario(row.organization_id, lead.ownerUserId, {
        title: truncar(tituloComValor(traduzir("Lead ganho", idioma), lead.valor)),
        body: truncar(dia ? `${lead.title} · ${dia}` : lead.title),
        corpoSemPrevia: truncar(lead.title),
        tag: `${NOTIFY_KINDS.lead_won.tagPrefix}:${leadId}`,
        href,
      }, "lead_won");
    }
    return enviarParaUsuario(row.organization_id, lead.ownerUserId, {
      title: traduzir("Lead perdido", idioma),
      body: truncar(lead.title),
      corpoSemPrevia: truncar(lead.title),
      tag: `${NOTIFY_KINDS.lead_lost.tagPrefix}:${leadId}`,
      href,
    }, "lead_lost");
  },
};
