import { guardServiceEffect } from "@/lib/atendimento/fronteira-server";
import { currentExecutionBoundary } from "@/lib/atendimento/fronteira-server";
import { atualizarFontesDoServico } from "@/lib/agenda/servicos/consulta";
import { execucaoDoServico, reciboDoServico, rpcDoServico } from "@/lib/agenda/servicos/escrita";
import { createAdminClient } from "@/lib/supabase/admin";
import { randomUUID } from "node:crypto";
import type { Json } from "@/lib/database.types";
/**
 * A REGRA de marcar, remarcar e cancelar — fora da rota, de propósito.
 *
 * ⚠️ UMA FERRAMENTA MCP NÃO CHAMA ROTA NEXT. Não há `request`, não há cookie, e
 * a rota devolve `Response` em vez de dado. Por isso este repo tem o padrão do
 * `_handler` — messages, conversations, contacts, leads e pipelines já o usam: a
 * regra mora aqui, e a ROTA e a TOOL chamam a mesma função. A agenda era a
 * exceção, com a regra inline na rota, e por isso as três ferramentas de escrita
 * do agente não tinham o que embrulhar.
 *
 * ⚠️ A ORGANIZAÇÃO ENTRA POR PARÂMETRO (`ctx.organization_id`), nunca resolvida
 * aqui. Quem chama é que sabe de onde ela vem: a rota tira do cookie validado, a
 * tool tira do contexto do agente. Se este arquivo lesse cookie, deixaria de
 * servir à tool — que é o motivo de ele existir.
 *
 * ⚠️ E O `organization_id` VAI EM TODA QUERY. Pelo MCP o client é service-role e
 * a RLS não vale: sem o filtro explícito, a leitura entregaria ao modelo
 * compromisso de outra organização — e ler não devolve erro, então nada
 * quebraria; o agente só passaria a "saber" coisas que não são da casa dele.
 *
 * A recusa sai como `ApiError`: a rota a traduz em `fail()`, a tool a traduz
 * para o modelo, e nenhum dos dois reimplementa a decisão.
 */
import { coletaOQueOcupa, horariosLivresDaOrg } from "@/lib/agenda/consulta";
import {
  DURACAO_MAXIMA_MIN,
  DURACAO_MINIMA_MIN,
  duracaoEscolhidaValida,
} from "@/lib/agenda/duracao-escolhida";
import { colide } from "@/lib/agenda/horarios-livres";
import {
  atividadeDaTransicao,
  gatilhoDaTransicao,
  type SituacaoAnterior,
  type Transicao,
} from "@/lib/agenda/laco";
import { NOME_GENERICO_DO_TIPO } from "@/lib/agenda/tipos";
import { autorParaCriacao, fecharOLaco } from "@/lib/agenda/laco-do-compromisso";
import { ApiError } from "@/lib/api/types";
import { comIdempotencia, hashDoCorpo, identidadeDoAtor } from "@/lib/api/idempotency";
import type { Actor, HandlerCtx } from "@/lib/api/handlers/types";
import { atorEhChaveDeIntegracao, contatosPessoais } from "@/lib/api/recurso-pessoal";
import { audit } from "@/lib/audit";
import { colunasDeAtorNoAudit } from "@/lib/audit/ator";
import { roleAtLeast } from "@/lib/auth/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { traduzir } from "@/lib/i18n/dicionario";
import { PESSOA_NAO_RECEBE, naoRecebeAtendimento } from "@/lib/team/recebe-atendimento";

type SB = SupabaseClient;

/** A recusa da coleta vira código de wire — um mapa, não `if` espalhado. */
const CODIGO_DA_RECUSA = {
  tipo_desconhecido: { status: 404, code: "not_found" },
  tipo_desativado: { status: 422, code: "agenda_tipo_desativado" },
  sem_responsavel: { status: 422, code: "agenda_sem_responsavel" },
  jornada_mal_configurada: { status: 422, code: "agenda_disponibilidade_invalida" },
  erro_interno: { status: 500, code: "internal_error" },
} as const;

export interface MarcarInput {
  event_type_id: string;
  starts_at: string;
  owner_user_id?: string;
  contact_id?: string;
  conversation_id?: string;
  title?: string;
  notes?: string;
  /**
   * Observação do compromisso — o campo `description` do calendário externo.
   *
   * Distinto de `notes`: `notes` é anotação INTERNA (numa clínica, queixa) e
   * não entra na revisão publicável (`fn_google_projection_stamp`). Sem este
   * campo a observação gravava em `notes` e o calendário nascia mudo.
   */
  description?: string;
  /**
   * Endereço/local DESTE compromisso. Ausente herda o do tipo; `""` grava
   * vazio — quem apagou o que o tipo sugeria quis apagar, não herdar de novo.
   */
  location_details?: string;
  /**
   * Convidado externo, digitado na tela. `""` limpa; ausente não mexe.
   *
   * NÃO é o e-mail da ficha do contato. O contato (quem é atendido) entra no
   * convite do Google pelo e-mail da ficha, quando existe. Este campo é a outra
   * pessoa — acompanhante, responsável. Quem transforma os dois em `attendees`
   * é o worker de push.
   */
  guest_email?: string;
  participant_name?: string;
  participants?: string[];
  /**
   * A duração deste atendimento, em minutos — ausente, a do tipo (issue #3709).
   *
   * ⚠️ ELA É O COMPRIMENTO DO COMPROMISSO (`ends_at`), não uma coluna: em
   * `calendar_appointments` a duração É o intervalo. Um valor fora de 5…1440 é
   * recusado aqui com 422, e não silenciosamente trocado pelo do tipo — quem
   * pediu 3 minutos precisa saber que não marcou 30.
   *
   * É o que muda o TAMANHO DO BLOCO e, com ele, tudo o que depende dele: a
   * checagem de horário livre passa a exigir este tanto de tempo vago
   * (`exigeHorarioLivre`), o Google publica o evento com este fim, e o lembrete
   * continua sendo o do tipo.
   */
  duration_minutes?: number;
  expected_service_revision?: number;
}

export interface AlterarInput {
  id: string;
  revision?: number;
  outcome_message_id?: string;
  confirmation_next_at?: string;
  starts_at?: string;
  status?: "confirmed" | "completed" | "no_show";
  notes?: string;
  /** Igual ao de `MarcarInput`: `""` desconvida, ausente não mexe. */
  guest_email?: string;
  /**
   * O texto do bloco na grade (#3776). Ausente não mexe; vazio é RECUSA — a
   * régua da edição, e o porquê, estão em `tituloDoCompromisso` na rota.
   */
  title?: string;
}

export interface CancelarInput {
  id: string;
  revision?: number;
  reason: string;
}

/**
 * A AGENDA DO COLEGA SÓ É DO COLEGA QUANDO A ORGANIZAÇÃO DESLIGA A OPÇÃO.
 *
 * ─── O que era, e por que virou opção ─────────────────────────────────────
 *
 * Qualquer Atendente cancelava e remarcava o compromisso de qualquer colega: a
 * rota nunca perguntou de quem era o compromisso. É o pedido original da issue
 * #978 ("minha agenda seja só minha"), e a decisão do mantenedor no fio
 * (16/09) NÃO foi uma guarda fixa — é uma OPÇÃO POR ORGANIZAÇÃO, LIGADA POR
 * PADRÃO, com rótulo em Configurações › Tipos de agendamento.
 *
 *   LIGADA    (o padrão, e o que já existia): este bloco não faz nada.
 *   DESLIGADA: o Atendente só mexe no compromisso de que é DONO. Gerente e
 *              Administrador seguem mexendo em tudo.
 *
 * ─── A MESMA REGRA ESTÁ NO BANCO, E DE PROPÓSITO ──────────────────────────
 *
 * `fn_appointment_change_core` recusa com `appointment_do_colega` (42501) a
 * mudança de compromisso alheio (migration 0343). Aqui a recusa vem ANTES, com
 * a frase em português e o código de wire próprio, porque a rota é o que uma
 * pessoa vê — e porque o handler também atende MCP e webhook. Duas cópias da
 * mesma regra só valem se a régua for UMA: quem lê a opção é
 * `fn_colegas_podem_mexer_na_agenda`, a mesma função que o núcleo consulta.
 *
 * ─── PARA QUEM VALE, E ISSO É DECLARADO ───────────────────────────────────
 *
 *   * `"user"` — sessão de gente — com papel abaixo de `manager`: recortado por
 *     dono quando a opção está desligada. É o caso que a decisão descreve.
 *   * `ai_agent`, `api_token`, `webhook_source`: NÃO são "um atendente" e não
 *     têm agenda própria. O que os governa continua sendo o papel do token, que
 *     a rota já cobra em `requireRole`, e as permissões de cada ferramenta.
 *     Esta opção não acrescenta recorte por dono para eles — mudar isso seria
 *     inventar escopo que o mantenedor não decidiu.
 *   * Compromisso SEM dono (`owner_user_id` nulo): com a opção desligada o
 *     Atendente não mexe, porque não é a agenda dele. É o lado conservador da
 *     mesma frase, e é o que o banco também faz (`is distinct from auth.uid()`).
 *
 * ─── O QUE ESTA OPÇÃO NÃO MUDA ────────────────────────────────────────────
 *
 * A LEITURA. Quem é Atendente continua recebendo a grade da organização inteira
 * — `useAgendamentos()` não manda `owner_user_id` e o recorte da grade só tem
 * `{de, ate}` (`hooks/agenda/useAgendamentos.ts` e `lib/agenda/consulta.ts`).
 * Isso é decisão do mantenedor, em aberto, e está declarado no PR da issue —
 * não é efeito colateral desta migration.
 */
async function colegasPodemMexerNaAgenda(supabase: SB, ctx: HandlerCtx): Promise<boolean> {
  const { data, error } = await supabase.rpc("fn_colegas_podem_mexer_na_agenda", {
    p_org: ctx.organization_id,
  });
  if (error) throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  // Ausente ou corpo estranho é LIGADO — o padrão, a mesma régua do banco e de
  // `colegasPodemMexerNaAgendaLigado` (lib/schemas/settings.ts).
  return data !== false;
}

/**
 * A corrida que a conferência da rota não viu: dois pedidos leram a mesma grade livre e o gatilho
 * `fn_agenda_sem_sobreposicao` (migration 0937) recusou o segundo com 23P01. É a mesma recusa de
 * horário ocupado que `exigeHorarioLivre` devolve, só que vinda do banco.
 */
const SQLSTATE_HORARIO_TOMADO = "23P01";
const RECUSA_HORARIO_TOMADO =
  "Este horário acabou de ser ocupado por outro compromisso. Consulte os horários livres e escolha outro.";

function recusaDeHorarioTomado(requestId: string): ApiError {
  return new ApiError(422, "agenda_horario_indisponivel", undefined, requestId, RECUSA_HORARIO_TOMADO);
}

/** A recusa de mexer na agenda alheia com a opção desligada — uma frase só. */
const RECUSA_DO_COLEGA =
  "Esta empresa está com “Atendentes podem mexer na agenda dos colegas” desligado: " +
  "você mexe só nos compromissos de que é responsável. Peça a um gerente ou administrador.";

/**
 * A PERGUNTA QUE VEM ANTES DA LEITURA — e ela é o que evita ler a opção à toa.
 *
 * As duas peças juntas são a régua, exportadas porque o teste as fixa
 * (`tests/unit/agenda-dos-colegas-e-opcao-da-org.test.ts` prova a matriz
 * inteira: as duas posições da opção, os quatro papéis humanos e o compromisso
 * sem dono) e porque as duas chamadas do handler — a mudança e a criação —
 * precisam responder IGUAL. Duas cópias da mesma pergunta divergem no primeiro
 * ajuste.
 *
 * Duas das respostas são conhecidas sem banco nenhum: IA, token de servidor e
 * webhook não são "um atendente" (o que os governa é o papel do token, cobrado
 * na rota), e Gerente ou Administrador mexe em tudo. Só o Atendente de gente,
 * mexendo no compromisso de OUTRA pessoa, depende do que está gravado na
 * organização.
 *
 * Ler a opção quando a resposta já é conhecida custaria uma ida ao banco em TODO
 * cancelamento, remarcação e marcação — inclusive nas da própria agenda — e
 * faria a rota depender de uma função que pode não existir numa instalação
 * antiga para deixar alguém escrever na agenda DELE. A régua continua UMA:
 * `recusaMudancaNaAgendaAlheia` é esta função E a opção.
 */
export function aOpcaoPodeRecortar(actor: Actor, ehDono: boolean): boolean {
  // IA e integração não são "um atendente" e não têm agenda própria: o que as
  // governa é o papel do token, cobrado na rota.
  if (actor.type !== "user") return false;
  // Gerente e Administrador seguem mexendo em tudo — a decisão diz os dois.
  if (roleAtLeast(actor.role, "manager")) return false;
  // O dono mexe no que é dele em QUALQUER posição da opção. Compromisso SEM dono
  // (`ehDono` falso para todo mundo) fica com Gerente e Administrador, acima.
  return !ehDono;
}

export function recusaMudancaNaAgendaAlheia(
  actor: Actor,
  opcaoLigada: boolean,
  ehDono: boolean,
): boolean {
  // LIGADA é o padrão e o comportamento de sempre: nada muda. É a última
  // pergunta, e é por isso que a leitura da opção só acontece quando
  // `aOpcaoPodeRecortar` já disse que ela pode mudar alguma coisa.
  return aOpcaoPodeRecortar(actor, ehDono) && !opcaoLigada;
}

/**
 * A opção está desligada e o compromisso NÃO é de quem está pedindo?
 *
 * Chamada por `alterarAgendamentoHandler` e `cancelarAgendamentoHandler` logo
 * depois de `exigeAgendamento` — antes de qualquer escrita, e é o mesmo ponto
 * em que o banco recusa (`appointment_do_colega`, migration 0343).
 */
async function exigeDonoDoCompromisso(
  supabase: SB,
  ctx: HandlerCtx,
  atual: Record<string, unknown>,
): Promise<void> {
  // Serviço coletivo sem profissional é uma agenda da equipe, não a agenda privada de um colega.
  if (atual.service_occurrence_id && atual.owner_user_id === null) return;
  const ehDono = ctx.actor.type === "user" && atual.owner_user_id === ctx.actor.id;
  if (!aOpcaoPodeRecortar(ctx.actor, ehDono)) return;
  const ligada = await colegasPodemMexerNaAgenda(supabase, ctx);
  if (!recusaMudancaNaAgendaAlheia(ctx.actor, ligada, ehDono)) return;
  throw new ApiError(403, "appointment_do_colega", undefined, ctx.requestId, RECUSA_DO_COLEGA);
}

const ENDPOINT_IDEMPOTENCIA_AGENDA = "/api/v1/agenda/agendamentos";

/**
 * Cria o recibo no handler compartilhado, onde REST e MCP chegam ao mesmo
 * efeito persistente. Requests externos fornecem a chave pelo header; o
 * runtime interno deriva uma chave estável do job e do input validado. Claim
 * muda a cada reclaim e boundary delimita autorização, por isso nenhum dos dois
 * identifica a operação.
 */
export async function marcarAgendamentoHandler(
  supabase: SB,
  ctx: HandlerCtx,
  input: MarcarInput,
): Promise<Record<string, unknown>> {
  const chave =
    ctx.idempotencyKey ??
    (ctx.sourceJobId ? `agent-job:${ctx.sourceJobId}:${hashDoCorpo(input)}` : null);
  if (chave === null) return executarCriacaoDeAgendamento(supabase, ctx, input);

  const desfecho = await comIdempotencia({
    // Servidor, não a sessão: `idempotency_keys` não é acessível a `authenticated` (0969).
    db: createAdminClient(),
    organizationId: ctx.organization_id,
    endpoint: ENDPOINT_IDEMPOTENCIA_AGENDA,
    chave,
    // Chave do cliente: vale por QUEM chamou. Chave derivada do job interno já
    // é única por job + input, e o ator pode mudar entre tentativas (run novo).
    ator: ctx.idempotencyKey !== undefined ? identidadeDoAtor(ctx.actor) : "job-interno",
    corpo: input,
    executar: async () => ({
      resposta: await executarCriacaoDeAgendamento(supabase, ctx, input),
      status: 201,
    }),
  });

  if (desfecho.tipo === "conflito") {
    throw new ApiError(
      409,
      "idempotency_conflict",
      undefined,
      ctx.requestId,
      "Esta chave de idempotência já foi usada com outro conteúdo.",
    );
  }
  if (desfecho.tipo === "em_curso") {
    throw new ApiError(
      409,
      "idempotency_in_progress",
      undefined,
      ctx.requestId,
      "A mesma requisição ainda está em curso. Tente de novo em instantes.",
    );
  }
  if (desfecho.tipo === "replay" && desfecho.resposta.service_occurrence_id) {
    const receipts = Array.isArray(desfecho.resposta.appointments) ? desfecho.resposta.appointments as Record<string, unknown>[] : [desfecho.resposta];
    const { data: rows, error } = await supabase.from("calendar_appointments").select("*")
      .eq("organization_id", ctx.organization_id).in("id", receipts.map((r) => String(r.id)));
    if (error || !rows || rows.length !== receipts.length) throw new ApiError(409, "conflict", undefined, ctx.requestId, "O recibo mudou. Consulte as reservas atuais antes de continuar.");
    const current = rows.map((row) => reciboDoServico({ ...row, deduplicated: true }));
    return { ...current[0], ...(Array.isArray(desfecho.resposta.appointments) ? { appointments: current } : {}) };
  }
  return desfecho.resposta;
}

async function executarCriacaoDeAgendamento(
  supabase: SB,
  ctx: HandlerCtx,
  input: MarcarInput,
): Promise<Record<string, unknown>> {
  const inicio = new Date(input.starts_at);

  // A DURAÇÃO ESCOLHIDA NA MARCAÇÃO (issue #3709). Fora da faixa dos moldes é
  // recusa NOMEADA, não troca silenciosa pelo padrão: quem digitou 3 ou 5000
  // minutos precisa saber que não marcou o que pediu. A faixa é a mesma dos
  // `check` de `calendar_event_types` e de `calendar_service_schedule`
  // (`lib/agenda/duracao-escolhida.ts`).
  if (input.duration_minutes !== undefined && !duracaoEscolhidaValida(input.duration_minutes)) {
    throw new ApiError(
      422,
      "agenda_duracao_invalida",
      undefined,
      ctx.requestId,
      `A duração precisa ser um número inteiro de minutos entre ${DURACAO_MINIMA_MIN} e ${DURACAO_MAXIMA_MIN}.`,
    );
  }

  const { data: tipo, error: erroTipo } = await supabase
    .from("calendar_event_types")
    .select(
      "id, name, is_active, duration_minutes, default_owner_user_id, requires_confirmation, location_kind, location_details, service_enabled",
    )
    .eq("organization_id", ctx.organization_id)
    .eq("id", input.event_type_id)
    .maybeSingle();
  if (erroTipo) throw new ApiError(500, "internal_error", undefined, ctx.requestId, erroTipo.message);
  if (!tipo) {
    throw new ApiError(404, "not_found", undefined, ctx.requestId, "Tipo de agendamento não encontrado.");
  }
  if (!tipo.is_active) {
    throw new ApiError(422, "agenda_tipo_desativado", undefined, ctx.requestId, `"${tipo.name}" está desativado.`);
  }

  if (tipo.service_enabled) {
    // ⚠️ NUM SERVIÇO A DURAÇÃO NÃO É DA MARCAÇÃO. Ela vem da agenda publicada
    // (`calendar_service_schedule.duration_minutes`, por faixa ou por horário) e
    // é ela que a reserva confere contra a capacidade. Deixar passar em silêncio
    // gravaria um bloco com um comprimento que a vaga anunciada não conhece —
    // recusar com o motivo é a única resposta honesta (issue #3709).
    if (input.duration_minutes !== undefined) {
      throw new ApiError(
        422,
        "agenda_duracao_do_servico",
        undefined,
        ctx.requestId,
        "Neste serviço a duração é definida na agenda do serviço e não pode ser trocada na marcação.",
      );
    }
    // Refresh de servidor explícito. A mutação humana abaixo continua pela sessão e pelo escritor nativo.
    await atualizarFontesDoServico(ctx.actor.type === "user" ? createAdminClient() : supabase, ctx.organization_id, tipo.id, input.owner_user_id);
    const booking = tipo.location_kind === "google_meet" ? ctx.meetingBooking : undefined;
    if (booking && (booking.boundary.organization_id !== ctx.organization_id || booking.boundary.contact_id !== input.contact_id || ctx.actor.type !== "ai_agent"))
      throw new ApiError(403, "forbidden", undefined, ctx.requestId, "A conversa deste atendimento mudou.");
    await guardServiceEffect();
    const serviceInput = { ...input, expected_revision: input.expected_service_revision,
        operation_key: ctx.idempotencyKey ?? (ctx.sourceJobId ? `agent-job:${ctx.sourceJobId}:${hashDoCorpo(input)}` : randomUUID()),
        conversation_id: currentExecutionBoundary()?.conversation_id ?? input.conversation_id ?? null,
        meeting_delivery: booking ? { state: "waiting_for_link", generation: randomUUID(), service_boundary: booking.boundary,
          source_operation_id: booking.sourceJobId, booking_claim: booking.claim, authorized_by: { kind: ctx.actor.type, id: ctx.actor.id } } : { state: "none" } };
    const raw = ctx.actor.type === "user"
      ? await rpcDoServico(supabase, ctx, "fn_appointment_change", { p_id: null, p_revision: null, p_patch: { create_service_booking: serviceInput } }, false)
      : await rpcDoServico(supabase, ctx, input.participants ? "fn_calendar_service_book_group" : "fn_calendar_service_book", { p_input: serviceInput, p_execution: execucaoDoServico() });
    const rows = (Array.isArray(raw) ? raw : [raw]).map(reciboDoServico);
    for (const row of rows.filter((r) => !r.deduplicated)) {
      const transicao: Transicao = row.status === "pending" ? "pending" : "confirmed";
      await fecharOLaco(supabase, ctx, { appointmentId: String(row.id), contactId: input.contact_id ?? null,
        atividade: atividadeDaTransicao(null, transicao), gatilho: gatilhoDaTransicao(null, transicao), transicao,
        fusoDoCompromisso: String(row.time_zone), nomeDoTipo: tipo.name });
      void audit({ action: "agenda.appointment_created", actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
        actorApiTokenId: colunasDeAtorNoAudit(ctx.actor).actorApiTokenId,
        organizationId: ctx.organization_id, resourceType: "calendar_appointment", resourceId: row.id, requestId: ctx.requestId,
        metadata: { event_type_id: tipo.id, service: true, participant_count: rows.length } });
    }
    return { ...rows[0], ...(input.participants ? { appointments: rows } : {}) };
  }

  const donoId = input.owner_user_id ?? tipo.default_owner_user_id;
  if (!donoId) {
    throw new ApiError(
      422,
      "agenda_sem_responsavel",
      undefined,
      ctx.requestId,
      `"${tipo.name}" não tem responsável definido, e sem responsável não há agenda.`,
    );
  }
  // Compromisso NOVO não fica com quem não recebe atendimento (migration 1322). Com sessão de pessoa, cliente de
  // servidor filtrado pela organização do contexto: a RLS só mostra a um atendente a própria linha.
  if (await naoRecebeAtendimento(ctx.actor.type === "user" ? createAdminClient() : supabase, ctx.organization_id, donoId)) {
    throw new ApiError(
      422,
      input.owner_user_id ? "validation_failed" : "agenda_sem_responsavel",
      undefined,
      ctx.requestId,
      traduzir(
        input.owner_user_id
          ? PESSOA_NAO_RECEBE
          : "O responsável deste tipo de agendamento não recebe atendimento. Escolha outro em Configurações > Agenda.",
        ctx.idioma ?? "pt-BR",
      ),
    );
  }

  // ─── A CRIAÇÃO: O RESPONSÁVEL RESOLVIDO, E O ACHADO DO MANTENEDOR ─────────
  //
  // A recusa existe só quando as TRÊS coisas valem juntas: (a) quem pede é
  // pessoa e está abaixo de `manager` — a régua é `aOpcaoPodeRecortar` —, (b) o
  // responsável resolvido NÃO é quem pede, e (c) a opção está DESLIGADA.
  //
  // ⚠️ A régua aqui é o `donoId` JÁ RESOLVIDO, e não só o que veio no corpo — é
  // pedido textual do mantenedor no fio da issue #978 (16/09): "escolher o tipo
  // de outra pessoa não pode virar atalho". `donoId` sai de `input.owner_user_id`
  // quando o campo vem e do responsável PADRÃO DO TIPO
  // (`calendar_event_types.default_owner_user_id`) quando não vem; com a opção
  // desligada os DOIS caminhos escrevem na agenda de um colega, então os dois
  // recusam. Sem esta simetria, bastaria escolher o tipo cujo responsável padrão
  // é a outra pessoa para contornar a opção.
  //
  // ⚠️ Só a ROTA cobra isto na criação: o INSERT abaixo é direto na tabela (com
  // service role), então não passa por `fn_appointment_change_core`, que é onde
  // o banco cobra a mesma regra na alteração e no cancelamento.
  const ehDonoDoQueVaiNascer = ctx.actor.type === "user" && donoId === ctx.actor.id;
  if (aOpcaoPodeRecortar(ctx.actor, ehDonoDoQueVaiNascer)) {
    const agendaDosColegasLigada = await colegasPodemMexerNaAgenda(supabase, ctx);
    if (recusaMudancaNaAgendaAlheia(ctx.actor, agendaDosColegasLigada, ehDonoDoQueVaiNascer)) {
      throw new ApiError(403, "appointment_do_colega", undefined, ctx.requestId, RECUSA_DO_COLEGA);
    }
  }

  // O `contact_id` É INPUT EXTERNO E PRECISA SER RESOLVIDO, não repassado.
  //
  // ⚠️ Ele atravessava a borda cru: `lib/mcp/tools/agendamento.ts:259` aceita
  // `z.string().uuid()` livre do modelo, e o INSERT abaixo o gravava sem
  // perguntar de quem é. Este handler roda com service role e filtra
  // `organization_id` em toda query — `contact_id` era o ÚNICO campo de entrada
  // que não era resolvido. Pela rota HTTP bastava um `agent` da org A.
  //
  // Hoje não vaza PII (a tela lê contatos com a sessão do usuário, sob RLS, e
  // volta nulo) e não permite enumerar (o par 201/404 só confirma um uuid que
  // quem chamou já tem). O que preocupa é o DEPOIS: o cabeçalho da migration
  // 0177 diz que `contact_id` é "quem recebe o LEMBRETE". No dia em que o worker
  // de lembrete nascer, esta linha vira a organização A mandando WhatsApp para o
  // cliente da B — e `on delete restrict` faz a linha ficar presa numa org que
  // não a enxerga nem consegue soltá-la.
  //
  // O molde é o de `app/api/v1/messages/_handler.ts:333` — resolver contra a org
  // e recusar com 404, sem dizer se o id existe noutro lugar.
  if (input.contact_id) {
    const { data: contato, error: erroContato } = await supabase
      .from("contacts")
      .select("id, is_personal")
      .eq("id", input.contact_id)
      .eq("organization_id", ctx.organization_id)
      .maybeSingle();
    if (erroContato) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, erroContato.message);
    }
    const pessoal = (contato as { is_personal?: boolean } | null)?.is_personal === true;
    if (!contato || (pessoal && atorEhChaveDeIntegracao(ctx.actor))) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Contato não encontrado.");
    }
  }

  // O FIM nasce da duração ESCOLHIDA quando ela veio, e do molde quando não.
  // Tudo o que depende do tamanho do bloco sai daqui: a checagem de horário
  // livre (que precisa exigir ESTE tanto de tempo vago), o `ends_at` gravado, o
  // evento do Google e a altura do bloco na grade.
  const duracaoMin = input.duration_minutes ?? Number(tipo.duration_minutes);
  const fim = new Date(inicio.getTime() + duracaoMin * 60_000);
  const consulta = await exigeHorarioLivre(supabase, ctx, {
    eventTypeId: tipo.id,
    donoId,
    inicio,
    fim,
    duracaoMin,
  });

  const booking = tipo.location_kind === "google_meet" ? ctx.meetingBooking : undefined;
  if (booking && (booking.boundary.organization_id !== ctx.organization_id || booking.boundary.contact_id !== input.contact_id || ctx.actor.type !== "ai_agent")) {
    throw new ApiError(403,"forbidden",undefined,ctx.requestId,"A conversa deste atendimento mudou.");
  }
  const delivery = booking ? { state:"waiting_for_link",generation:randomUUID(),service_boundary:booking.boundary,source_operation_id:booking.sourceJobId,
    booking_claim:booking.claim,authorized_by:{kind:ctx.actor.type,id:ctx.actor.id} } : {state:"none"};
  // A consulta pode esperar rede. Revalidar o turno depois dela, antes da escrita.
  await guardServiceEffect();
  const { data: criado, error: erroInsert } = await supabase
    .from("calendar_appointments")
    .insert({
      organization_id: ctx.organization_id,
      event_type_id: tipo.id,
      title: input.title ?? tipo.name,
      starts_at: inicio.toISOString(),
      ends_at: fim.toISOString(),
      // O fuso do compromisso é campo de primeira classe: é o da JORNADA, onde
      // o horário foi decidido, e ele viaja até o lembrete (ACHADO 09).
      time_zone: consulta.fusoDaRegra,
      status: tipo.requires_confirmation ? "pending" : "confirmed",
      owner_user_id: donoId,
      contact_id: input.contact_id ?? null,
      conversation_id: booking?.boundary.conversation_id ?? input.conversation_id ?? null,
      meeting_delivery: delivery as unknown as Json,
      location_kind: tipo.location_kind,
      location_details:
        input.location_details !== undefined
          ? input.location_details.trim() || null
          : tipo.location_details,
      description: input.description !== undefined ? input.description.trim() || null : null,
      notes: input.notes ?? null,
      // `|| null` e não `?? null`: a rota deixa passar `""` (o campo limpo na
      // tela), e string vazia gravada seria um convidado sem e-mail — que faz o
      // Google recusar o EVENTO INTEIRO, não só o convidado.
      guest_email: input.guest_email || null,
      created_by_kind: autorParaCriacao(ctx.actor),
      created_by_user_id: ctx.actor.type === "user" ? ctx.actor.id : null,
      source: ctx.actor.type === "user" ? "ui" : "mcp",
    })
    .select("id, starts_at, ends_at, status, time_zone, revision, meeting_state, meeting_url")
    .single();
  if (erroInsert) {
    if (erroInsert.code === SQLSTATE_HORARIO_TOMADO) throw recusaDeHorarioTomado(ctx.requestId);
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, erroInsert.message);
  }

  const transicao: Transicao = criado.status === "pending" ? "pending" : "confirmed";
  await fecharOLaco(supabase, ctx, {
    appointmentId: criado.id,
    contactId: input.contact_id ?? null,
    atividade: atividadeDaTransicao(null, transicao),
    gatilho: gatilhoDaTransicao(null, transicao),
    transicao,
    fusoDoCompromisso: criado.time_zone,
    nomeDoTipo: tipo.name,
  });

  void audit({
    action: "agenda.appointment_created",
    actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
    // Por chave de API (`POST` com `dsk_…`) o ator do audit é o token.
    actorApiTokenId: colunasDeAtorNoAudit(ctx.actor).actorApiTokenId,
    organizationId: ctx.organization_id,
    resourceType: "calendar_appointment",
    resourceId: criado.id,
    requestId: ctx.requestId,
    metadata: { event_type_id: tipo.id, owner_user_id: donoId, time_zone: criado.time_zone },
  });

  return criado as Record<string, unknown>;
}

/**
 * ⚠️ REMARCAR NÃO É CANCELAR MAIS CRIAR — é a MESMA linha mudando de horário.
 *
 * 1. A TIMELINE conta a história certa. Cancelar+criar emitiria
 *    `appointment_cancelled` seguido de `appointment_scheduled`: duas linhas
 *    dizendo que o cliente desistiu e voltou, quando ele só mudou de horário.
 * 2. O ESPELHO NO GOOGLE é atualizado, não destruído e refeito — recriar exigiria
 *    casar o evento antigo lá fora, e casar por janela de horário erra nos dois
 *    sentidos (barrado até haver identificador próprio no espelho).
 * 3. O `id` que o cliente já recebeu continua valendo.
 *
 * `rescheduled_from_id` fica VAZIO: ele é do fluxo em que a remarcação gera
 * compromisso NOVO (auto-agendamento), que não existe. Usá-lo aqui seria
 * inventar encadeamento onde há uma linha só.
 */
export async function alterarAgendamentoHandler(
  supabase: SB,
  ctx: HandlerCtx,
  input: AlterarInput,
): Promise<Record<string, unknown>> {
  const atual = await exigeAgendamento(supabase, ctx, input.id, [
    "id",
    "revision",
    "event_type_id",
    "owner_user_id",
    "contact_id",
    "starts_at",
    // `ends_at` entrou com a #3709: remarcar PRESERVA o comprimento do bloco.
    // Sem ele o novo fim saía do molde do tipo, e um atendimento de 90 minutos
    // voltava a ter 30 no primeiro arrasto — em silêncio, e com a grade
    // desenhando um bloco que já não é o combinado.
    "ends_at",
    "status",
    "time_zone",
    "service_occurrence_id",
    "source",
  ]);

  // Permissão PRIMEIRO (403 de quem não pode mexer neste compromisso), e só
  // depois a recusa do Calendly (409). Na reunião do Calendly, título, notas,
  // convidado e desfecho seguem editáveis aqui; só o HORÁRIO é do Calendly.
  await exigeDonoDoCompromisso(supabase, ctx, atual);

  if (
    atual.source === "calendly" &&
    input.starts_at &&
    new Date(input.starts_at).getTime() !== new Date(atual.starts_at as string).getTime()
  ) {
    throw recusaDoCalendly(ctx.requestId);
  }

  if (input.revision !== undefined && input.revision !== Number(atual.revision)) throw new ApiError(409,"conflict",undefined,ctx.requestId,"O compromisso mudou. Recarregue antes de confirmar.");
  if (atual.status === "cancelled") {
    throw new ApiError(
      422,
      "agenda_ja_cancelado",
      undefined,
      ctx.requestId,
      "Este agendamento foi cancelado. Marque um novo em vez de reabrir este.",
    );
  }

  const mudanca: Record<string, unknown> = {};
  if (input.status === "completed" || input.status === "no_show") {
    if (ctx.actor.type !== "user") throw new ApiError(403,"forbidden",undefined,ctx.requestId,"Peça à equipe para confirmar a presença no compromisso. Uma interpretação de texto não registra o fato.");
    if (input.outcome_message_id) mudanca.outcome_message_id=input.outcome_message_id;
  }
  if(input.confirmation_next_at) mudanca.confirmation_next_at=input.confirmation_next_at;
  if (input.notes !== undefined) mudanca.notes = input.notes;
  /**
   * O TÍTULO ENTRA PELO MESMO `mudanca` — e o vazio morre aqui TAMBÉM.
   *
   * A rota já recusa `""` no schema, mas o handler é a mesma porta da
   * ferramenta MCP (`lib/mcp/tools/agendamento.ts`) e de qualquer chamador
   * interno. Deixar a recusa só na rota faria o título em branco chegar à RPC
   * por um caminho que não foi medido — e lá o resultado seria um erro de
   * constraint (`not null`), em inglês, sem apontar o campo.
   */
  if (input.title !== undefined) {
    const titulo = input.title.trim();
    if (!titulo) {
      throw new ApiError(
        422,
        "agenda_titulo_vazio",
        undefined,
        ctx.requestId,
        "O título do compromisso não pode ficar vazio. Escreva um nome ou desmarque e marque de novo com o título do tipo.",
      );
    }
    mudanca.title = titulo;
  }
  // Trocar SÓ o convidado não é remarcação nem mudança de situação, então não
  // produz `transicao` — e não deveria: a timeline do lead não ganha notícia
  // por causa de um e-mail digitado. Quem leva a mudança ao Google é a coluna
  // gerada `needs_google_push` (migration 0225), que compara a revisão
  // publicável com o último aceite; notes e metadata não criam intenção.
  if (input.guest_email !== undefined) mudanca.guest_email = input.guest_email || null;
  let transicao: Transicao | null = null;

  if (input.starts_at) {
    const novoInicio = new Date(input.starts_at);
    const { data: tipo } = await supabase
      .from("calendar_event_types")
      .select("id, duration_minutes")
      .eq("organization_id", ctx.organization_id)
      .eq("id", (atual.event_type_id as string | null) ?? "")
      .maybeSingle();
    if (!tipo) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "O tipo deste agendamento não existe mais.");
    }

    /**
     * O COMPRIMENTO DO BLOCO QUE JÁ EXISTE — ele viaja com a remarcação.
     *
     * ⚠️ A duração é do COMPROMISSO, não do molde: quem marcou 90 minutos porque
     * o atendimento é longo não pode ver o bloco virar 30 ao arrastá-lo de
     * terça para quinta. O molde do tipo é só o PADRÃO de quem está marcando do
     * zero (issue #3709). Um intervalo ilegível (linha antiga, fim antes do
     * começo) cai no molde, que é o comportamento anterior.
     */
    const duracaoDoBlocoMin = duracaoDoBloco(
      atual.starts_at as string,
      atual.ends_at as string | null,
      Number(tipo.duration_minutes),
    );
    const novoFim = new Date(novoInicio.getTime() + duracaoDoBlocoMin * 60_000);

    // ⚠️ O PRÓPRIO COMPROMISSO OCUPA O HORÁRIO DELE. Remarcar para o mesmo
    // instante é no-op — sem esta guarda ele se veria como conflito e recusaria
    // a si mesmo.
    const mesmoHorario = new Date(atual.starts_at as string).getTime() === novoInicio.getTime();
    if (!mesmoHorario) {
      // REMARCAR segue a mesma assimetria de marcar (`exigeHorarioLivre`): a
      // pessoa que combinou o encaixe por fora da grade precisa poder movê-lo
      // também, senão o compromisso nasce possível e fica preso.
      if (atual.service_occurrence_id) {
        await atualizarFontesDoServico(ctx.actor.type === "user" ? createAdminClient() : supabase, ctx.organization_id, tipo.id, atual.owner_user_id as string | null);
        mudanca.starts_at = novoInicio.toISOString();
      } else {
      const consulta = await exigeHorarioLivre(supabase, ctx, {
        eventTypeId: tipo.id,
        donoId: atual.owner_user_id as string,
        inicio: novoInicio,
        fim: novoFim,
        // A grade confere o tamanho do bloco que ESTE compromisso tem, não o do
        // molde — senão remarcar um atendimento de 90 minutos passaria por cima
        // de outro de 30 (issue #3709).
        duracaoMin: duracaoDoBlocoMin,
        ignorarAgendamentoId: atual.id as string,
      });
      mudanca.starts_at = novoInicio.toISOString();
      mudanca.ends_at = novoFim.toISOString();
      mudanca.time_zone = consulta.fusoDaRegra;
      }
      transicao = "rescheduled";
    }
  }

  if (input.status && input.status !== atual.status) {
    // ⚠️ DESFECHO É SOBRE O PASSADO. `completed` e `no_show` respondem "o que
    // aconteceu?", e num compromisso que ainda não começou não aconteceu nada.
    //
    // Isto não era guardado, e o buraco ficou barato enquanto só gente marcava
    // pela tela — os botões Realizado/Faltou vivem no histórico. Deixa de ser
    // barato agora que `crm_set_appointment_outcome` põe a mesma escrita na mão
    // de um modelo, que decide por texto e não por onde clicou.
    //
    // O dano do `no_show` prematuro é concreto e não é só um registro errado:
    // `no_show` está em `LIBERAM_O_HORARIO` (`lib/agenda/ocupados.ts`), então
    // ele DEVOLVE ao pool um horário que o cliente ainda espera. Outro cliente
    // pega, e os dois aparecem na mesma hora.
    //
    // O `completed` prematuro tem outro dano: grava `appointment_completed` na
    // timeline e some com os botões da tela, tirando de quem atendeu a chance de
    // registrar o que de fato aconteceu.
    //
    // A guarda é AQUI, no handler, e não na ferramenta: a regra não é sobre quem
    // chama. Recusa de negócio com o código do repo — a tool a traduz em resposta
    // ao modelo, sem derrubar o turno.
    if (
      (input.status === "completed" || input.status === "no_show") &&
      new Date(atual.starts_at as string).getTime() > Date.now()
    ) {
      throw new ApiError(
        422,
        "agenda_ainda_nao_aconteceu",
        undefined,
        ctx.requestId,
        "Este compromisso ainda não começou — não dá para registrar se a pessoa veio ou faltou. " +
          "Se ela avisou que não vem, desmarque em vez de registrar falta.",
      );
    }
    mudanca.status = input.status;
    // Remarcar vence: se vieram os dois, a notícia da timeline é a remarcação.
    transicao = transicao ?? input.status;
  }

  if (Object.keys(mudanca).length === 0) return { id: atual.id, inalterado: true };

  const salvo = await alteraComRevisao(supabase,ctx,input.id,input.revision ?? Number(atual.revision),mudanca);

  if (transicao) {
    await fecharOLaco(supabase, ctx, {
      appointmentId: atual.id as string,
      contactId: (atual.contact_id as string | null) ?? null,
      atividade: atividadeDaTransicao(atual.status as SituacaoAnterior, transicao),
      gatilho: gatilhoDaTransicao(atual.status as SituacaoAnterior, transicao),
      transicao,
      fusoDoCompromisso: String(salvo.time_zone),
      nomeDoTipo: await nomeDoTipoDoCompromisso(supabase, ctx, atual.event_type_id as string | null),
      outcome: {revision:salvo.revision,source_kind:salvo.outcome_source_kind,message_id:salvo.outcome_message_id,recorded_at:salvo.outcome_recorded_at},
    });

    void audit({action: transicao === "rescheduled" ? "agenda.appointment_rescheduled" : transicao === "completed" || transicao === "no_show" ? "agenda.appointment_outcome_recorded" : "agenda.appointment_updated",
      actorUserId:ctx.actor.type === "user" ? ctx.actor.id : null,organizationId:ctx.organization_id,
      actorApiTokenId:colunasDeAtorNoAudit(ctx.actor).actorApiTokenId,
      resourceType:"calendar_appointment",resourceId:input.id,requestId:ctx.requestId,
      metadata:{status:salvo.status,revision:salvo.revision,outcome_source_kind:salvo.outcome_source_kind,outcome_message_id:salvo.outcome_message_id}});

  }

  if (!transicao) void audit({action:"agenda.appointment_updated",actorUserId:ctx.actor.type==="user"?ctx.actor.id:null,
    actorApiTokenId:colunasDeAtorNoAudit(ctx.actor).actorApiTokenId,
    organizationId:ctx.organization_id,resourceType:"calendar_appointment",resourceId:input.id,requestId:ctx.requestId,
    metadata:{revision:salvo.revision,confirmation_next_at:salvo.confirmation_next_at}});
  return salvo as Record<string, unknown>;
}

/**
 * Cancela de verdade (status), não apaga a linha: o histórico do que foi marcado
 * e desmarcado é o que deixa o Radar distinguir lead que desistiu de lead que
 * nunca marcou, e o agente não reoferecer o horário que a pessoa recusou.
 *
 * ⚠️ O MOTIVO É OBRIGATÓRIO — é o que a equipe lê ao ver o horário vago. Sem ele,
 * alguém liga para o cliente perguntando o que houve, ou não liga e o lead esfria
 * sem ninguém saber por quê.
 */
export async function cancelarAgendamentoHandler(
  supabase: SB,
  ctx: HandlerCtx,
  input: CancelarInput,
): Promise<Record<string, unknown>> {
  const atual = await exigeAgendamento(supabase, ctx, input.id, [
    "id",
    "revision",
    // `owner_user_id` entrou com a opção "agenda dos colegas" (migration 0343,
    // issue #978): é a coluna que a recusa lê. Sem ela, o cancelamento era a
    // ÚNICA das duas mudanças que não sabia de quem era o compromisso — e o
    // caminho mais fácil de apagar a agenda de um colega.
    "owner_user_id",
    "contact_id",
    "event_type_id",
    "status",
    "time_zone",
    "source",
  ]);

  // Permissão primeiro (403), depois a recusa do Calendly (409): cancelar a
  // reunião do Calendly é lá, e o cliente é avisado por ele.
  await exigeDonoDoCompromisso(supabase, ctx, atual);

  if (atual.source === "calendly") throw recusaDoCalendly(ctx.requestId);

  // Idempotente: cancelar o que já está cancelado devolve o estado, não erro —
  // quem chamou queria o compromisso desmarcado, e ele está.
  if (input.revision !== undefined && input.revision !== Number(atual.revision)) throw new ApiError(409,"conflict",undefined,ctx.requestId,"O compromisso mudou. Recarregue antes de confirmar.");
  if (atual.status === "cancelled") {
    return { id: atual.id, status: "cancelled", ja_estava: true };
  }

  const salvo = await alteraComRevisao(supabase,ctx,input.id,input.revision ?? Number(atual.revision),{
    status:"cancelled",cancellation_reason:input.reason,
  });

  await fecharOLaco(supabase, ctx, {
    appointmentId: atual.id as string,
    contactId: (atual.contact_id as string | null) ?? null,
    atividade: atividadeDaTransicao(atual.status as SituacaoAnterior, "cancelled"),
    gatilho: gatilhoDaTransicao(atual.status as SituacaoAnterior, "cancelled"),
    transicao: "cancelled",
    fusoDoCompromisso: atual.time_zone as string,
    nomeDoTipo: await nomeDoTipoDoCompromisso(supabase, ctx, atual.event_type_id as string | null),
  });

  void audit({
    action: "agenda.appointment_cancelled",
    actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
    actorApiTokenId: colunasDeAtorNoAudit(ctx.actor).actorApiTokenId,
    organizationId: ctx.organization_id,
    resourceType: "calendar_appointment",
    resourceId: atual.id as string,
    requestId: ctx.requestId,
    metadata: { reason: input.reason },
  });

  return salvo as Record<string, unknown>;
}

/**
 * REUNIÃO DO CALENDLY SE REMARCA E SE CANCELA LÁ.
 *
 * O Calendly é a fonte dela: o convite, o lembrete e o link saem de lá, e a
 * mudança volta para cá pelo webhook (`lib/calendly/processar.ts`). Remarcar ou
 * cancelar só deste lado deixaria o cliente com o horário antigo no e-mail dele
 * e o Calendly segurando a vaga. Registrar presença (Compareceu, Faltou) continua
 * aqui, porque isso o Calendly não sabe. Vale para a tela, para a API e para as
 * ferramentas do agente (`crm_reschedule_appointment`, `crm_cancel_appointment`),
 * que passam por este mesmo handler.
 */
export const MENSAGEM_DA_REUNIAO_DO_CALENDLY = "Esta reunião veio do Calendly. Remarque ou cancele por lá.";

function recusaDoCalendly(requestId: string): ApiError {
  return new ApiError(409, "agenda_reuniao_do_calendly", undefined, requestId, MENSAGEM_DA_REUNIAO_DO_CALENDLY);
}

/** O compromisso, ou 404 — sempre com o filtro de organização. */
/**
 * O NOME DO TIPO DE ATENDIMENTO — lido da linha, nunca digitado aqui.
 *
 * Ele viaja no payload do gatilho de automação (`event.event_type_name`) e é o
 * ÚNICO campo por onde uma regra distingue "Limpeza" de "Avaliação": a linha do
 * compromisso guarda `event_type_id`, um uuid que ninguém digita numa condição.
 * O editor de regras oferece exatamente essa condição ("Tipo de atendimento
 * contém …").
 *
 * ⚠️ ISTO JÁ FOI UM LITERAL, e o literal é o defeito. `alterar` e `cancelar`
 * passavam `"Agendamento"` cravado, então três dos quatro gatilhos
 * (`confirmed`, `rescheduled`, `cancelled`) emitiam sempre a mesma palavra —
 * a condição aparecia na tela, o operador a salvava, e ela não casava nunca.
 * Controle decorativo é pior que controle ausente: a pessoa acredita que
 * configurou.
 *
 * Uma consulta a mais por transição, e só quando há transição. `marcar` não
 * chama esta função porque já tem a linha do tipo em mãos.
 */
async function nomeDoTipoDoCompromisso(
  supabase: SB,
  ctx: HandlerCtx,
  eventTypeId: string | null,
): Promise<string> {
  if (!eventTypeId) return NOME_GENERICO_DO_TIPO;
  const { data } = await supabase
    .from("calendar_event_types")
    .select("name")
    .eq("organization_id", ctx.organization_id)
    .eq("id", eventTypeId)
    .maybeSingle();
  const nome = (data as { name?: string | null } | null)?.name;
  // O tipo apagado depois do compromisso é o único caminho até aqui. Falhar a
  // leitura NÃO pode desfazer um cancelamento já gravado.
  return nome?.trim() ? nome : NOME_GENERICO_DO_TIPO;
}

async function exigeAgendamento(
  supabase: SB,
  ctx: HandlerCtx,
  id: string,
  colunas: string[],
): Promise<Record<string, unknown>> {
  const { data, error } = await supabase
    .from("calendar_appointments")
    .select([...new Set([...colunas, "service_occurrence_id", "service_block"])].join(", "))
    .eq("organization_id", ctx.organization_id)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  if (!data) {
    throw new ApiError(404, "not_found", undefined, ctx.requestId, "Agendamento não encontrado.");
  }
  const row = data as unknown as Record<string, unknown>;
  // Compromisso de contato pessoal: a chave de integração recebe o mesmo 404 do que não existe.
  if (
    typeof row.contact_id === "string" &&
    atorEhChaveDeIntegracao(ctx.actor) &&
    (await contatosPessoais(supabase, ctx.organization_id, [row.contact_id])).size > 0
  ) {
    throw new ApiError(404, "not_found", undefined, ctx.requestId, "Agendamento não encontrado.");
  }
  if (row.service_block) throw new ApiError(403, "forbidden", undefined, ctx.requestId, "Gerencie este bloqueio em Configurações da Agenda, com seu alcance explícito.");
  return row;
}

/**
 * Quem pode marcar FORA da grade de horários.
 *
 * A grade (início da jornada + múltiplos da duração) é o que o sistema OFERECE.
 * Uma pessoa da equipe precisa poder marcar o que combinou por fora dela — o
 * cliente que só pode 10:30, o encaixe, o atendimento que começa mais cedo. Era
 * o que o sistema anterior deste negócio permitia, e a falta disso obrigaria a
 * equipe a mudar o horário do cliente para caber numa régua interna.
 *
 * ⚠️ A IA NÃO PODE, e essa é a assimetria inteira. Ela oferece o que a agenda
 * publicou; escolher um horário que ninguém publicou é decisão de quem responde
 * pelo negócio. É a mesma separação que o envio já faz — pessoa passa por cima
 * do modo de teste do canal, agente não.
 *
 * Integração por token também não: `deriveActor` (`lib/mcp/auth.ts`) devolve
 * `api_token` para token sem escopo de agente, e `webhook_source` não é gente.
 * Só `"user"` — a sessão de alguém da equipe — escolhe o encaixe.
 */
export function podeMarcarForaDaGrade(actor: Actor): boolean {
  return actor.type === "user";
}

/**
 * QUANTO DURA O BLOCO QUE JÁ EXISTE, em minutos — o comprimento que a
 * remarcação carrega junto (issue #3709).
 *
 * A duração de um compromisso não é coluna: é `ends_at - starts_at`. Aqui ela é
 * lida do par, com três guardas: datas ilegíveis, `ends_at` ausente e um
 * intervalo fora da faixa dos moldes caem no PADRÃO do tipo — que é exatamente
 * o comportamento anterior a esta entrega. Preferir o padrão a um número
 * absurdo é a escolha segura: um fim inventado pode encavalar com o próximo
 * paciente.
 */
function duracaoDoBloco(inicioISO: string, fimISO: string | null, padraoMin: number): number {
  if (!fimISO) return padraoMin;
  const minutos = Math.round((new Date(fimISO).getTime() - new Date(inicioISO).getTime()) / 60_000);
  return duracaoEscolhidaValida(minutos) ? minutos : padraoMin;
}

/**
 * O horário pedido pode ser marcado por QUEM está pedindo?
 *
 * ⚠️ Pela MESMA coleta que responde o GET e as ferramentas de leitura
 * (`horariosLivresDaOrg`), nunca por uma segunda. Duas coletas divergem no
 * primeiro ajuste: se a regra do que OCUPA mudar, uma muda e a outra não — e aí
 * a tela oferece horário que a escrita recusa, ou a escrita aceita um que a tela
 * não ofereceu e alguém chega numa hora que já tinha dono.
 *
 * Duas perguntas, conforme o ator (`podeMarcarForaDaGrade`):
 *
 * - **A grade** (IA, token, webhook): o horário é um dos slots que
 *   `horariosLivres` calcula para a janela `[inicio, fim]` DO PRÓPRIO PEDIDO —
 *   não para o dia. Essa conta segura o alinhamento ao expediente, o aviso
 *   mínimo, a janela de reserva e a ocupação que CRUZA o pedido.
 *
 *   Alguns furos em que esta conta deixava passar o que o GET do dia esconde,
 *   anteriores ao encaixe, foram medidos em 2026-09-15 chamando este handler
 *   com a coleta de verdade sobre o banco em memória de
 *   `tests/unit/pessoa-marca-fora-da-grade.test.ts`. Os três estão fechados:
 *   · **buffer contra vizinho** (issue #876, PR #1027) — `coletaOQueOcupa` só
 *     trazia o que cruza `[inicio, fim]`, e com `buffer_before_minutes = 30` o
 *     pedido de 13:00Z não via o vizinho que termina 12:45Z. `horariosLivresDaOrg`
 *     agora alarga a coleta por `buffer_before`/`buffer_after`. Vigiado pelos
 *     casos de intervalo antes do atendimento no mesmo arquivo de teste.
 *
 *   · **remarcar contando a si mesmo** (issue #1084) — o efeito colateral do
 *     alargamento acima: a coleta passou a ver também o PRÓPRIO compromisso de
 *     saída. Com 30 min de intervalo antes, a IA remarcando 13:00Z → 14:00Z
 *     levava 422 `agenda_horario_indisponivel`; sem intervalo, o mesmo movimento
 *     era aceito. A grade agora repassa `ignorarAgendamentoId` a
 *     `horariosLivresDaOrg`. Vigiado pelos casos de remarcação com intervalo no
 *     mesmo arquivo de teste — inclusive um CONTROLE de que o intervalo segue
 *     valendo contra OUTRO compromisso.
 *
 *   · **exceção de data à noite** foi fechada (issue #878, PR #882): era colhida
 *   pela data UTC de `inicio`/`fim`, e em São Paulo 21:00 do dia 07 é 00:00Z do
 *   dia 08 — o pedido era ACEITO num dia inteiro bloqueado. `horariosLivresDaOrg`
 *   agora a busca no dia LOCAL do fuso da jornada, com um dia de margem de cada
 *   lado. Vigiado por "a exceção de data é do dia LOCAL" em
 *   `tests/unit/pessoa-marca-fora-da-grade.test.ts`.
 * - **O encaixe** (pessoa): as regras da grade são dispensadas — é a escolha
 *   explícita de quem atende —, mas a OCUPAÇÃO REAL não
 *   (`exigeSemSobreposicao`).
 *
 * ⚠️ A decisão mora AQUI DENTRO, e não em quem chama, de propósito: quando cada
 * chamador relaxava a grade e lembrava de chamar a sobreposição ao lado, nada
 * impedia um terceiro caminho de relaxar e esquecer. Um chamador novo desta
 * função não tem como dispensar a grade sem levar a conferência junto.
 *
 * A leitura de `horariosLivresDaOrg` acontece nos dois ramos porque é dela que
 * sai `fusoDaRegra`, que vira `time_zone` do compromisso e viaja até o lembrete.
 */
async function exigeHorarioLivre(
  supabase: SB,
  ctx: HandlerCtx,
  args: {
    eventTypeId: string;
    donoId: string;
    inicio: Date;
    fim: Date;
    /**
     * O comprimento que este pedido exige livre, em minutos — o mesmo de
     * `fim - inicio`, quando quem chama quer a grade calculada para ele.
     *
     * ⚠️ SEM ISTO A GRADE MENTE. Ela confere o horário pedido contra os slots
     * que `horariosLivres` calcula para a janela do pedido, e o slot tem o
     * comprimento do MOLDE: um atendimento de 90 minutos sobre um de 30 às 09:30
     * passava, porque a colisão checada era de 30 (issue #3709). Ausente, o
     * motor usa a duração do tipo, como sempre.
     */
    duracaoMin?: number;
    /**
     * O compromisso sendo remarcado: ocupa o horário de ONDE SAI, não o de DESTINO.
     *
     * Vale para os DOIS ramos. A pergunta é a mesma nos dois — "o que já está
     * tomado?" — e a resposta tem de excluir este compromisso. No encaixe quem
     * exclui é `exigeSemSobreposicao`; na grade o id vai a `horariosLivresDaOrg`,
     * que o repassa à coleta. Sem isso, com intervalo configurado, o próprio
     * compromisso cruzava a janela alargada e a IA remarcando para logo depois do
     * próprio fim levava 422 `agenda_horario_indisponivel` por causa de si mesma
     * (issue #1084).
     */
    ignorarAgendamentoId?: string;
  },
): Promise<{ fusoDaRegra: string }> {
  const consulta = await horariosLivresDaOrg(supabase, ctx.organization_id, {
    eventTypeId: args.eventTypeId,
    ownerUserId: args.donoId,
    de: args.inicio,
    ate: args.fim,
    agora: new Date(),
    ignorarAgendamentoId: args.ignorarAgendamentoId,
    duracaoMin: args.duracaoMin ?? null,
  });

  if (!consulta.ok) {
    const { status, code } = CODIGO_DA_RECUSA[consulta.codigo];
    throw new ApiError(status, code, undefined, ctx.requestId, consulta.motivoParaOperador);
  }
  if (!consulta.publicouHorarios) {
    throw new ApiError(
      422,
      "agenda_fora_da_jornada",
      undefined,
      ctx.requestId,
      "Este responsável ainda não publicou horários de atendimento.",
    );
  }

  const foraDaGrade = podeMarcarForaDaGrade(ctx.actor);
  if (foraDaGrade) {
    await exigeSemSobreposicao(supabase, ctx, args);
  } else if (!consulta.slots.some((s) => s.inicio.getTime() === args.inicio.getTime())) {
    throw new ApiError(
      422,
      "agenda_horario_indisponivel",
      undefined,
      ctx.requestId,
      "Este horário não está disponível. Consulte os horários livres e escolha outro.",
    );
  }
  return { fusoDaRegra: consulta.fusoDaRegra };
}

/**
 * O encaixe não cruza a OCUPAÇÃO REAL do dono — a metade da grade que vale para
 * todo mundo.
 *
 * Ocupação real é o que `coletaOQueOcupa` devolve, a mesma coleta da grade:
 * outro agendamento que não liberou o horário (`LIBERAM_O_HORARIO`, em
 * `lib/agenda/ocupados.ts`) e evento do Google Agenda selecionado que ocupa. SEM
 * buffer, sem exceção de data e sem expediente — essas são regras de oferta, e o
 * encaixe existe para passar por cima delas. Ignorar a ocupação, ao contrário,
 * produz duas pessoas na mesma cadeira.
 *
 * Esta leitura é a guarda que explica a recusa e que enxerga o Google. A corrida entre ela e o
 * INSERT é do gatilho `fn_agenda_sem_sobreposicao` (migration 0937), que só conhece os
 * compromissos do CRM; o 23P01 dele volta como o mesmo 422 (`recusaDeHorarioTomado`).
 *
 * O GOOGLE QUE ELA VÊ NÃO DEPENDE DE QUEM PERGUNTA (issue #879, PR #883). Até
 * aqui dependia: a coleta chegava aos eventos pelo embed
 * `calendar_connections!inner`, tabela cuja RLS só mostra a conexão ao próprio
 * dono e a `manager`+, e para um `agent` marcando na agenda de OUTRA pessoa o
 * Google dela ficava fora da conta — medido num Postgres descartável com o
 * `baseline.sql`: dono 1 evento, gerente 1, atendente 0. `coletaOQueOcupa` lê
 * agora por `fn_agenda_ocupacao_google_do_dono` (migration 0260), `security
 * definer` que confere o pertencimento e devolve só ocupação — e a rota continua
 * passando o client de SESSÃO. Vigiado no banco por
 * `tests/invariants/agenda-ocupacao-google-do-dono.test.ts` e aqui por "o
 * ENCAIXE do atendente em cima do Google do dono é RECUSADO".
 */
async function exigeSemSobreposicao(
  supabase: SB,
  ctx: HandlerCtx,
  args: { donoId: string; inicio: Date; fim: Date; ignorarAgendamentoId?: string },
): Promise<void> {
  const oQueOcupa = await coletaOQueOcupa(supabase, ctx.organization_id, {
    donoId: args.donoId,
    de: args.inicio,
    ate: args.fim,
    ignorarAgendamentoId: args.ignorarAgendamentoId,
  });
  if (!oQueOcupa.ok) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, "Não foi possível conferir a agenda.");
  }
  const pedido = { inicio: args.inicio.getTime(), fim: args.fim.getTime() };
  const cruza = oQueOcupa.ocupados.some((o) => colide(o.inicio.getTime(), o.fim.getTime(), pedido));
  if (cruza) {
    throw new ApiError(
      422,
      "agenda_horario_indisponivel",
      undefined,
      ctx.requestId,
      "Este horário já está ocupado na agenda de quem atende — por outro compromisso ou pelo Google Agenda.",
    );
  }
}

async function alteraComRevisao(supabase:SB,ctx:HandlerCtx,id:string,revision:number,patch:Record<string,unknown>):Promise<Record<string,unknown>> {
  await guardServiceEffect();
  const execution = execucaoDoServico();
  const {data,error}=await supabase.rpc("fn_appointment_change",{p_org:ctx.organization_id,p_id:id,p_revision:revision,p_patch:{...patch,...(execution ? {_service_execution:execution} : {})}});
  // D-160: horário já tomado (exclusão 23P01) volta como a recusa nomeada, antes do mapeamento genérico.
  if(error?.code === SQLSTATE_HORARIO_TOMADO) throw recusaDeHorarioTomado(ctx.requestId);
  // Preserve upstream PT409 and the backward-compatible 40001 conflict mapping.
  const conflito=error?.code === "PT409" || error?.code === "40001";
  if(error) throw new ApiError(conflito ? 409 : error.code === "42501" ? 403 : error.code === "P0002" ? 404 : 422,
    conflito ? "conflict" : error.code === "42501" ? "forbidden" : error.code === "P0002" ? "not_found" : "validation_failed",undefined,ctx.requestId,
    conflito ? "Este compromisso mudou. Atualize os dados antes de confirmar novamente." : error.message.includes("service_human_confirmation_required") ? "A confirmação deste serviço depende da equipe. A reserva continua aguardando." : "Não foi possível alterar este compromisso. Confira a presença, o horário e a mensagem vinculada.");
  const row = data as Record<string,unknown>;
  return row.service_occurrence_id ? reciboDoServico(row) : row;
}
