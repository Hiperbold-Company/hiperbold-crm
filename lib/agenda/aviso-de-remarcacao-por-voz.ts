/**
 * O CONTATO É AVISADO NO WHATSAPP QUANDO A LIGAÇÃO REMARCA O COMPROMISSO DELE.
 *
 * ## Por que existe
 *
 * O agente de voz remarca durante a ligação (`workers/voice-agent/agenda-da-voz.ts`),
 * com confirmação falada. Na ligação a pessoa é reconhecida só pelo número, e
 * número se forja: quem liga com o identificador de outra pessoa conseguiria
 * mover o horário dela sem que ela soubesse. Decisão do dono do produto
 * (02/12): a remarcação continua acontecendo na ligação, sem código e sem
 * bloqueio, e o contato recebe no WhatsApp um aviso a cada remarcação feita
 * pela voz — com a data antiga, a nova e "se não foi você, fale com a gente".
 *
 * ## Por que um evento próprio, e não `appointment.rescheduled`
 *
 * `appointment.rescheduled` é emitido por toda remarcação (tela, agente de
 * texto, Google, voz) com `autor = 'ai'` igual para voz e texto, e os
 * consumidores dele avisam o DONO (`aviso-de-agendamento.ts`) ou rodam as
 * regras da organização. Nenhum avisa o contato. Distinguir a voz ali exigiria
 * mexer no emissor comum a todos os caminhos; um evento-comando emitido SÓ
 * pela ponte de voz deixa o texto e a tela intocados por construção.
 *
 * ## O caminho
 *
 *   ponte de voz (`publicarAvisoDeRemarcacaoPorVoz`, nunca lança)
 *     → `event_log` `appointment.voice_reschedule_notice_requested`
 *     → handler do dreno (`aplicaAvisoDeRemarcacaoPorVoz`, abaixo)
 *     → a MESMA cadeia do lembrete ao contato (`app/api/v1/cron/agenda-reminder`):
 *       `is_blocked`/`is_personal`, modo leitura, `resolverRemetenteDoLembrete`
 *       (número do tipo → conversa da reserva → único canal; janela de 24 h),
 *       janela de disparo do canal (`adiarAteAJanelaAbrir` → `retry`),
 *       `espacarEnvio`, `ensureConversation` e `sendMessageHandler`, que é a
 *       porta de saída de todo envio (opt-out, contato pessoal, janela).
 *
 * ## O payload não é confiável
 *
 * `emit_event` aceita tipo novo de qualquer membro `agent` da organização. Por
 * isso o handler não acredita no payload: confere na linha REAL do compromisso
 * (da organização do evento, do contato, não cancelado, já no horário novo) e
 * na linha REAL de `voice_calls` (mesma organização e mesmo contato).
 *
 * ## Uma remarcação, um aviso
 *
 * Duas camadas: a ponte não emite de novo para o mesmo compromisso + ligação +
 * horário novo; e o handler reserva o envio no próprio evento (compare-and-swap em
 * `event_log.metadata`) ANTES de enviar — como o carimbo do lembrete: o envio
 * que falha não é refeito, porque aviso repetido é pior que um a menos.
 *
 * ## NENHUM DESFECHO DE ESTADO DE MUNDO É `error`
 *
 * Sem canal, contato bloqueado, compromisso mudou: `skipped` com motivo, e o
 * motivo vai para o audit (sem texto, sem telefone). Só defeito de programa
 * chega ao `error`. E nada daqui volta para a remarcação: ela já foi gravada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { fusoDoLembrete } from "@/lib/agenda/lembrete-guardas";
import type { CanalDoLembrete, resolverRemetenteDoLembrete } from "@/lib/agenda/remetente-do-lembrete";
import type { EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO, normalizarIdioma, type Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import { OrgNaoOperanteError } from "@/lib/organizacao/operante";

import { ENTIDADE_DO_AGENDAMENTO } from "./tipos";

/** Evento-comando: a convenção `*_requested` é cobrada por `evento-comando-tem-consumidor`. */
export const EVENTO_AVISO_DE_REMARCACAO_POR_VOZ = "appointment.voice_reschedule_notice_requested";
export const AVISO_DE_REMARCACAO_POR_VOZ_HANDLER_KEY = "agenda-aviso-de-remarcacao-por-voz.v1";
/** A reserva do envio, gravada em `event_log.metadata` do próprio evento. */
export const CHAVE_DA_RESERVA = "aviso_de_remarcacao_reservado_em";

export const ACAO_AVISO_ENVIADO = "agenda.aviso_de_remarcacao_por_voz_enviado";
export const ACAO_AVISO_NAO_ENVIADO = "agenda.aviso_de_remarcacao_por_voz_nao_enviado";

// ─── O texto ────────────────────────────────────────────────────────────────

export interface EntradaDoTexto {
  /** Nome do TIPO de atendimento — nunca o título livre (pode ter dado de saúde). */
  tipoNome: string | null;
  antigo: Date | null;
  novo: Date;
  fuso: string;
  idioma?: Idioma;
}

function quandoNoFuso(instante: Date, fuso: string, idioma: Idioma): string {
  const etiqueta = tagDeIdioma(idioma);
  const dia = new Intl.DateTimeFormat(etiqueta, {
    timeZone: fuso,
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
  }).format(instante);
  const hora = new Intl.DateTimeFormat(etiqueta, {
    timeZone: fuso,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(instante);
  return `${dia} ${traduzir("às", idioma)} ${hora}`;
}

/**
 * Pura. Cada `traduzir` cobre só a parte FIXA; o nome do tipo é dado da
 * organização e nunca passa por tradução.
 */
export function textoDoAvisoDeRemarcacaoPorVoz(entrada: EntradaDoTexto): string {
  const idioma = entrada.idioma ?? IDIOMA_PADRAO;
  const t = (texto: string) => traduzir(texto, idioma);
  const linhas = [t("Seu compromisso foi remarcado por ligação.")];
  const tipo = entrada.tipoNome?.trim();
  if (tipo) linhas.push(`${t("Atendimento:")} ${tipo}`);
  if (entrada.antigo) linhas.push(`${t("Antes:")} ${quandoNoFuso(entrada.antigo, entrada.fuso, idioma)}`);
  linhas.push(`${t("Agora:")} ${quandoNoFuso(entrada.novo, entrada.fuso, idioma)}`);
  linhas.push(t("Se não foi você, fale com a gente por aqui."));
  return linhas.join("\n");
}

// ─── A emissão (ponte de voz) ───────────────────────────────────────────────

export interface RemarcacaoPorVoz {
  organizationId: string;
  appointmentId: string;
  contactId: string;
  callId: string;
  /** ISO do horário antes da remarcação; `null` quando não pôde ser lido. */
  startsAtAntigo: string | null;
  startsAtNovo: string;
}

function mesmoInstante(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return Number.isFinite(ta) && ta === tb;
}

/**
 * Publica o pedido de aviso. Devolve `true` quando gravou e `false` quando não
 * (falha ou já havia pedido desta ligação para o mesmo compromisso + horário novo).
 *
 * NUNCA lança: a remarcação já foi gravada e a fala de confirmação não pode
 * depender do aviso.
 */
export async function publicarAvisoDeRemarcacaoPorVoz(
  admin: SupabaseClient,
  r: RemarcacaoPorVoz,
): Promise<boolean> {
  try {
    const { data: anteriores, error: erroDeLeitura } = await admin
      .from("event_log")
      .select("id, payload")
      .eq("organization_id", r.organizationId)
      .eq("event_type", EVENTO_AVISO_DE_REMARCACAO_POR_VOZ)
      .eq("entity_id", r.appointmentId)
      .limit(50);
    if (erroDeLeitura) throw new Error(erroDeLeitura.message);
    // A chave é a LIGAÇÃO + o horário novo: a mesma remarcação não gera dois
    // pedidos, mas outra ligação que volta a mover para o mesmo horário (depois
    // de a equipe ter desfeito) é outra remarcação — e outro aviso.
    const repetido = ((anteriores ?? []) as Array<{ payload?: Record<string, unknown> | null }>).some(
      (e) => e.payload?.voice_call_id === r.callId && mesmoInstante(e.payload?.starts_at_novo, r.startsAtNovo),
    );
    if (repetido) return false;

    const { error } = await admin.from("event_log").insert({
      organization_id: r.organizationId,
      event_type: EVENTO_AVISO_DE_REMARCACAO_POR_VOZ,
      entity_kind: ENTIDADE_DO_AGENDAMENTO,
      entity_id: r.appointmentId,
      // Só ids e instantes: nada de título, nome ou telefone — o `event_log`
      // não é alcançado pela anonimização.
      payload: {
        appointment_id: r.appointmentId,
        contact_id: r.contactId,
        voice_call_id: r.callId,
        starts_at_antigo: r.startsAtAntigo,
        starts_at_novo: r.startsAtNovo,
      },
    });
    if (error) throw new Error(error.message);
    return true;
  } catch (err) {
    logger.warn("[voz.aviso-de-remarcacao] pedido de aviso não publicado; a remarcação segue gravada", {
      organization_id: r.organizationId,
      appointment_id: r.appointmentId,
      call_id: r.callId,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

// ─── O consumo (handler do dreno) ───────────────────────────────────────────

const payloadSchema = z.object({
  appointment_id: z.string().uuid(),
  contact_id: z.string().uuid(),
  voice_call_id: z.string().uuid(),
  starts_at_antigo: z.string().datetime({ offset: true }).nullable().optional(),
  starts_at_novo: z.string().datetime({ offset: true }),
});

export type MotivoDoAvisoNaoEnviado =
  | "payload_invalido"
  | "compromisso_nao_encontrado"
  | "compromisso_cancelado"
  | "compromisso_mudou_de_novo"
  | "ligacao_nao_confere"
  | "contato_nao_encontrado"
  | "contato_bloqueado"
  | "contato_pessoal"
  | "assinatura_suspensa"
  | "org_nao_operante"
  | "ja_reservado"
  | "reserva_falhou"
  | "erro_no_envio"
  | "falha_de_leitura"
  | Exclude<Awaited<ReturnType<typeof resolverRemetenteDoLembrete>>["motivo"], null>;

export interface EnvioDoAviso {
  organizationId: string;
  contactId: string;
  canalId: string;
  appointmentId: string;
  eventId: string;
  corpo: string;
}

export interface DepsDoAvisoDeRemarcacao {
  admin: SupabaseClient;
  clock: () => Date;
  /** Número do tipo → conversa da reserva → único canal (a régua do lembrete). */
  remetente: typeof resolverRemetenteDoLembrete;
  /** `null` = janela de disparo aberta; senão o ISO da próxima abertura. */
  janelaDeDisparo: (organizationId: string, canalId: string, agora: Date) => Promise<string | null>;
  modoLeitura: (organizationId: string) => Promise<boolean>;
  /** A saída: espaçamento do canal, conversa e `sendMessageHandler`. */
  enviar: (envio: EnvioDoAviso) => Promise<void>;
  audita: (entrada: {
    action: typeof ACAO_AVISO_ENVIADO | typeof ACAO_AVISO_NAO_ENVIADO;
    organizationId: string;
    resourceId: string;
    metadata: Record<string, unknown>;
  }) => void;
}

interface Compromisso {
  id: string;
  contact_id: string | null;
  conversation_id: string | null;
  starts_at: string;
  status: string;
  time_zone: string | null;
  calendar_event_types:
    | { name: string | null; reminder_channel_session_id: string | null }
    | Array<{ name: string | null; reminder_channel_session_id: string | null }>
    | null;
}

function resultado(status: HandlerResult["status"], detail: string, retry_at?: string): HandlerResult {
  return {
    consumer_key: AVISO_DE_REMARCACAO_POR_VOZ_HANDLER_KEY,
    status,
    detail,
    ...(retry_at ? { retry_at } : {}),
  };
}

export async function aplicaAvisoDeRemarcacaoPorVoz(
  deps: DepsDoAvisoDeRemarcacao,
  row: EventRow,
): Promise<HandlerResult> {
  // ⚠️ A organização é SEMPRE a da linha do evento; o client é de serviço e
  // ignora RLS — todo `select` abaixo filtra `organization_id` à mão.
  const org = row.organization_id;
  const { admin } = deps;

  const naoEnviado = (motivo: MotivoDoAvisoNaoEnviado, extra: Record<string, unknown> = {}): HandlerResult => {
    deps.audita({
      action: ACAO_AVISO_NAO_ENVIADO,
      organizationId: org,
      resourceId: row.entity_id ?? row.id,
      metadata: { motivo, event_id: row.id, ...extra },
    });
    logger.info("[voz.aviso-de-remarcacao] aviso não enviado", { organization_id: org, event_id: row.id, motivo });
    return resultado("skipped", motivo);
  };

  const lido = payloadSchema.safeParse(row.payload);
  if (!lido.success) return naoEnviado("payload_invalido");
  const p = lido.data;
  const rastro = { voice_call_id: p.voice_call_id };

  const { data: compromissoBruto, error: erroDoCompromisso } = await admin
    .from("calendar_appointments")
    .select(
      "id, contact_id, conversation_id, starts_at, status, time_zone, calendar_event_types(name, reminder_channel_session_id)",
    )
    .eq("organization_id", org)
    .eq("id", p.appointment_id)
    .maybeSingle();
  if (erroDoCompromisso) return naoEnviado("falha_de_leitura", rastro);
  const compromisso = compromissoBruto as Compromisso | null;
  if (!compromisso || compromisso.contact_id !== p.contact_id) return naoEnviado("compromisso_nao_encontrado", rastro);
  if (compromisso.status === "cancelled") return naoEnviado("compromisso_cancelado", rastro);
  // Remarcado de novo depois (pela voz, pela tela ou pelo texto): este aviso
  // falaria de um horário que já não vale.
  if (!mesmoInstante(compromisso.starts_at, p.starts_at_novo)) return naoEnviado("compromisso_mudou_de_novo", rastro);

  const { data: ligacao, error: erroDaLigacao } = await admin
    .from("voice_calls")
    .select("id")
    .eq("organization_id", org)
    .eq("id", p.voice_call_id)
    .eq("contact_id", p.contact_id)
    .maybeSingle();
  if (erroDaLigacao) return naoEnviado("falha_de_leitura", rastro);
  if (!ligacao) return naoEnviado("ligacao_nao_confere", rastro);

  const { data: contatoBruto, error: erroDoContato } = await admin
    .from("contacts")
    .select("id, phone_number, is_blocked, is_personal")
    .eq("organization_id", org)
    .eq("id", p.contact_id)
    .maybeSingle();
  if (erroDoContato) return naoEnviado("falha_de_leitura", rastro);
  const contato = contatoBruto as {
    id: string;
    phone_number: string | null;
    is_blocked: boolean | null;
    is_personal: boolean | null;
  } | null;
  if (!contato) return naoEnviado("contato_nao_encontrado", rastro);
  if (contato.is_blocked) return naoEnviado("contato_bloqueado", rastro);
  if (contato.is_personal) return naoEnviado("contato_pessoal", rastro);

  if (await deps.modoLeitura(org)) return naoEnviado("assinatura_suspensa", rastro);

  const agora = deps.clock();
  const tipo = Array.isArray(compromisso.calendar_event_types)
    ? (compromisso.calendar_event_types[0] ?? null)
    : compromisso.calendar_event_types;
  const escolha = await deps.remetente(
    admin,
    { organization_id: org, contact_id: p.contact_id, conversation_id: compromisso.conversation_id },
    tipo?.reminder_channel_session_id ?? null,
    agora,
    contato.phone_number,
  );
  // Fora da janela de 24 h não há modelo aprovado para ESTE texto (o do tipo é
  // de lembrete, com outras variáveis): não envia e registra.
  if (!escolha.canal) return naoEnviado(escolha.motivo, rastro);
  const canal: CanalDoLembrete = escolha.canal;

  // Janela de disparo do canal fechada: adia o EVENTO inteiro, antes da
  // reserva — nada é consumido, e o compromisso é conferido de novo na volta.
  const proximaAbertura = await deps.janelaDeDisparo(org, canal.id, agora);
  if (proximaAbertura) return resultado("retry", "fora_da_janela_de_disparo", proximaAbertura);

  const { data: organizacao } = await admin
    .from("organizations")
    .select("timezone, locale")
    .eq("id", org)
    .maybeSingle();
  const orgRow = organizacao as { timezone: string | null; locale: string | null } | null;
  const corpo = textoDoAvisoDeRemarcacaoPorVoz({
    tipoNome: tipo?.name ?? null,
    antigo: p.starts_at_antigo ? new Date(p.starts_at_antigo) : null,
    novo: new Date(p.starts_at_novo),
    fuso: fusoDoLembrete(compromisso.time_zone, orgRow?.timezone),
    idioma: normalizarIdioma(orgRow?.locale),
  });

  // A RESERVA ANTES DO ENVIO: compare-and-swap na linha do próprio evento. Quem
  // perde a corrida (ou o dreno que entregou de novo depois de uma queda entre
  // o envio e a marcação) não manda nada.
  const { data: reservado, error: erroDaReserva } = await admin
    .from("event_log")
    .update({ metadata: { ...(row.metadata ?? {}), [CHAVE_DA_RESERVA]: agora.toISOString() } })
    .eq("id", row.id)
    .eq("organization_id", org)
    .is(`metadata->>${CHAVE_DA_RESERVA}`, null)
    .select("id");
  if (erroDaReserva) return naoEnviado("reserva_falhou", rastro);
  if (!reservado || (reservado as unknown[]).length === 0) return resultado("skipped", "ja_reservado");

  try {
    await deps.enviar({
      organizationId: org,
      contactId: p.contact_id,
      canalId: canal.id,
      appointmentId: p.appointment_id,
      eventId: row.id,
      corpo,
    });
  } catch (err) {
    if (err instanceof OrgNaoOperanteError) return naoEnviado("org_nao_operante", rastro);
    logger.error("[voz.aviso-de-remarcacao] envio falhou", {
      organization_id: org,
      event_id: row.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return naoEnviado("erro_no_envio", rastro);
  }

  deps.audita({
    action: ACAO_AVISO_ENVIADO,
    organizationId: org,
    resourceId: p.appointment_id,
    metadata: { event_id: row.id, channel_session_id: canal.id, ...rastro },
  });
  return resultado("ok", "enviado");
}
