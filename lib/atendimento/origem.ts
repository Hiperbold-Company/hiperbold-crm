import { logger } from "@/lib/logger";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assertCurrentServiceBoundary,
  mesmaFronteira,
  parseServiceBoundary,
  type CurrentServiceBoundary,
  type ServiceBoundary,
} from "./fronteira";
import {
  assertFronteiraPelaRegra,
  currentExecutionBoundary,
  currentExecutionJob,
  guardServiceEffect,
  regraDaFronteiraDoJob,
} from "./fronteira-server";

/** Leitura confiável reutilizada na origem e imediatamente antes do transporte. */
export async function readServiceBoundarySupabase(
  admin: SupabaseClient,
  org: string,
  conversation: string,
): Promise<CurrentServiceBoundary | null> {
  const { data, error } = await admin.rpc("fn_service_boundary", {
    p_org: org,
    p_conversation: conversation,
  });
  if (error) throw error;
  if (!data) return null;
  const boundary = parseServiceBoundary(data);
  if (!boundary || boundary.organization_id !== org || boundary.conversation_id !== conversation)
    throw new Error("service_scope_mismatch");
  return { ...boundary, status: data.status, demanda_fechada_em: data.demanda_fechada_em };
}
/**
 * Abre (ou reabre) o atendimento: é o ato de quem INICIA uma conversa — envio,
 * campanha, inscrição de follow-up à mão ou pelos gatilhos de evento de negócio
 * (doc 478, #5745). Só chamadores internos autorizadores. Nunca para REANCORAR
 * trabalho que já nasceu com fronteira (tick, retry): fronteira congelada que
 * ficou velha é cancelada com aviso, não renovada (`lib/followup/engine.ts`).
 */
export async function beginServiceAtOrigin(
  admin: SupabaseClient,
  org: string,
  contact: string,
  session?: string,
): Promise<ServiceBoundary> {
  const inherited = currentExecutionBoundary();
  if (inherited) {
    await guardServiceEffect();
    if (inherited.organization_id !== org || inherited.contact_id !== contact)
      throw new Error("service_scope_mismatch");
    return inherited;
  }
  const { data, error } = await admin.rpc("fn_service_begin", {
    p_org: org,
    p_contact: contact,
    ...(session ? { p_session: session } : {}),
  });
  if (error) throw error;
  const boundary = parseServiceBoundary(data);
  assertCurrentServiceBoundary(
    boundary,
    boundary
      ? { ...boundary, status: data.status, demanda_fechada_em: data.demanda_fechada_em }
      : null,
  );
  return boundary!;
}
/**
 * A régua desta conferência é a do job em execução, e só quando a fronteira
 * conferida é EXATAMENTE a do escopo do job. Dentro do `case_reply_turn`, o
 * handler de envio confere de novo a fronteira do job: com a régua `snapshot`
 * ele vetava a resposta da equipe ao caso que a entrada do worker e
 * `sendTurnMessage` já tinham liberado depois de uma edição de próximo passo ou
 * prazo (oficial #6143). Fora disso — sem job, outro tipo de job, ou outra
 * fronteira — continua `snapshot`.
 */
function regraDaConferencia(boundary: ServiceBoundary | null) {
  const job = currentExecutionJob();
  if (!job || !mesmaFronteira(currentExecutionBoundary(), boundary)) return "snapshot" as const;
  return regraDaFronteiraDoJob(job.kind);
}
export async function assertServiceBoundarySupabase(
  admin: SupabaseClient,
  boundary: ServiceBoundary | null,
): Promise<void> {
  assertFronteiraPelaRegra(
    boundary,
    boundary
      ? await readServiceBoundarySupabase(admin, boundary.organization_id, boundary.conversation_id)
      : null,
    regraDaConferencia(boundary),
  );
}

export type ServiceOrigin =
  | { kind: "event"; event_id: string; organization_id: string; contact_id: string }
  | { kind: "continuation"; boundary: ServiceBoundary }
  | { kind: "command"; observed: Record<string, unknown> }
  | { kind: "unavailable"; reason: "origin_capture_failed" };
export async function observeServiceOrigin(
  admin: SupabaseClient,
  org: string,
  contact: string | null,
): Promise<ServiceOrigin | null> {
  if (!contact) return null;
  const inherited = currentExecutionBoundary();
  if (inherited) {
    await guardServiceEffect();
    return { kind: "continuation", boundary: inherited };
  }
  try {
    const { data, error } = await admin.rpc("fn_service_observe_command", {
      p_org: org,
      p_contact: contact,
    });
    if (error) throw error;
    return { kind: "command", observed: data };
  } catch {
    // A indisponibilidade do rastro não desfaz o movimento autorizado. O evento
    // carrega a recusa explícita, nunca um snapshot atual inventado no consumo.
    logger.error("service_origin_capture_failed", { organization_id: org, contact_id: contact });
    return { kind: "unavailable", reason: "origin_capture_failed" };
  }
}
/** Recibo do evento: resolução atômica compartilhada por consumers/retries. */
export async function serviceForEvent(
  admin: SupabaseClient,
  org: string,
  eventId: string,
  contact: string,
  session?: string,
): Promise<ServiceBoundary | null> {
  const { data, error } = await admin.rpc("fn_service_event_origin", {
    p_org: org,
    p_event: eventId,
    p_contact: contact,
    ...(session ? { p_session: session } : {}),
  });
  if (error) {
    if (error.code === "PT409" || error.code === "40001") return null;
    throw error;
  }
  const boundary = parseServiceBoundary(data);
  if (!boundary || boundary.organization_id !== org || boundary.contact_id !== contact)
    throw new Error("service_scope_mismatch");
  await assertServiceBoundarySupabase(admin, boundary);
  return boundary;
}
