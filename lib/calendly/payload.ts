/**
 * O CORPO DO WEBHOOK DO CALENDLY — validado com folga (`passthrough`), porque o
 * Calendly acrescenta campo sem avisar e um campo novo não pode derrubar o
 * recebimento. Só o que o CRM usa é exigido.
 *
 * Remarcação no Calendly são DOIS avisos: `invitee.canceled` com
 * `rescheduled: true` e `new_invitee`, e `invitee.created` com `old_invitee`.
 * A ordem de chegada não é garantida; quem resolve é `processar.ts`.
 */
import { z } from "zod";

export const EVENTOS_DO_CALENDLY = ["invitee.created", "invitee.canceled"] as const;
export type EventoDoCalendly = (typeof EVENTOS_DO_CALENDLY)[number];

const localSchema = z
  .object({
    type: z.string().nullish(),
    join_url: z.string().nullish(),
    location: z.string().nullish(),
  })
  .passthrough()
  .nullish();

const reuniaoSchema = z
  .object({
    uri: z.string().min(1),
    name: z.string().nullish(),
    start_time: z.string().datetime({ offset: true }),
    end_time: z.string().datetime({ offset: true }),
    location: localSchema,
    event_memberships: z.array(z.object({ user_email: z.string().nullish() }).passthrough()).nullish(),
  })
  .passthrough();

const perguntaSchema = z
  .object({ question: z.string().nullish(), answer: z.string().nullish(), position: z.number().nullish() })
  .passthrough();

export const convidadoSchema = z
  .object({
    uri: z.string().min(1),
    email: z.string().nullish(),
    name: z.string().nullish(),
    text_reminder_number: z.string().nullish(),
    timezone: z.string().nullish(),
    questions_and_answers: z.array(perguntaSchema).nullish(),
    cancel_url: z.string().nullish(),
    reschedule_url: z.string().nullish(),
    rescheduled: z.boolean().nullish(),
    old_invitee: z.string().nullish(),
    new_invitee: z.string().nullish(),
    cancellation: z
      .object({ reason: z.string().nullish(), canceler_type: z.string().nullish() })
      .passthrough()
      .nullish(),
    scheduled_event: reuniaoSchema,
  })
  .passthrough();

export type ConvidadoDoCalendly = z.infer<typeof convidadoSchema>;

const envelopeSchema = z.object({ event: z.string(), created_at: z.string().nullish(), payload: z.unknown() }).passthrough();

export type LeituraDoAviso =
  | { tipo: "valido"; evento: EventoDoCalendly; convidado: ConvidadoDoCalendly }
  | { tipo: "ignorado"; motivo: "evento_desconhecido" }
  | { tipo: "invalido" };

export function lerAvisoDoCalendly(corpo: unknown): LeituraDoAviso {
  const envelope = envelopeSchema.safeParse(corpo);
  if (!envelope.success) return { tipo: "invalido" };
  if (!(EVENTOS_DO_CALENDLY as readonly string[]).includes(envelope.data.event)) {
    return { tipo: "ignorado", motivo: "evento_desconhecido" };
  }
  const convidado = convidadoSchema.safeParse(envelope.data.payload);
  if (!convidado.success) return { tipo: "invalido" };
  return { tipo: "valido", evento: envelope.data.event as EventoDoCalendly, convidado: convidado.data };
}

/** O link da reunião, quando houver: `join_url`, senão o texto do local se for uma URL. */
export function linkDaReuniao(c: ConvidadoDoCalendly): string | null {
  const local = c.scheduled_event.location;
  const join = local?.join_url?.trim();
  if (join && /^https?:\/\//i.test(join)) return join;
  const texto = local?.location?.trim();
  if (texto && /^https?:\/\//i.test(texto)) return texto;
  return null;
}

/** O endereço ou texto do local quando NÃO é link (presencial, telefone). */
export function textoDoLocal(c: ConvidadoDoCalendly): string | null {
  const texto = c.scheduled_event.location?.location?.trim();
  if (!texto || /^https?:\/\//i.test(texto)) return null;
  return texto.slice(0, 300);
}

/** O telefone que o convidado deu: o do lembrete por SMS ou a resposta de uma pergunta de telefone. */
export function telefoneDoConvidado(c: ConvidadoDoCalendly): string | null {
  if (c.text_reminder_number?.trim()) return c.text_reminder_number.trim();
  for (const qa of c.questions_and_answers ?? []) {
    const pergunta = (qa.question ?? "").toLowerCase();
    if (/(telefone|celular|whats|phone|fone)/.test(pergunta) && qa.answer?.trim()) return qa.answer.trim();
  }
  return null;
}

/** Perguntas e respostas em texto curto, para a anotação interna. */
export function anotacaoDasRespostas(c: ConvidadoDoCalendly): string | null {
  const linhas = (c.questions_and_answers ?? [])
    .filter((qa) => qa.question?.trim() && qa.answer?.trim())
    .map((qa) => `${qa.question!.trim()}: ${qa.answer!.trim()}`);
  if (linhas.length === 0) return null;
  return `Respostas no Calendly:\n${linhas.join("\n")}`.slice(0, 2000);
}
