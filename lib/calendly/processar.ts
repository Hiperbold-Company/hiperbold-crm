/**
 * O NÚCLEO DO MÓDULO CALENDLY: um aviso validado vira (ou muda) uma reunião da
 * Agenda, ligada ao contato e ao negócio.
 *
 * ─── Regras ─────────────────────────────────────────────────────────────────
 *
 * 1. A ORGANIZAÇÃO ENTRA PELO CONTEXTO (resolvida pelo token do caminho do
 *    webhook ou pela sessão de quem conectou), nunca pelo corpo. O client é
 *    service role: TODA consulta filtra `organization_id`.
 * 2. DEDUPE pelo índice `(organization_id, source, external_ref)`, com
 *    `external_ref` = URI do convidado. Reentrega do mesmo aviso = sucesso
 *    idempotente, sem segundo efeito.
 * 3. REMARCAÇÃO são dois avisos de ordem livre. O `canceled` com
 *    `rescheduled: true` NÃO mexe em nada; só o `created` com `old_invitee` move
 *    a linha antiga para o novo horário e o novo `external_ref`. Assim a ordem
 *    não importa, nasce UMA reunião, e ninguém recebe a automação de
 *    "cancelado" nem vê o negócio ir para a etapa de cancelamento.
 * 4. NÃO CONFERE DISPONIBILIDADE: o Calendly já decidiu o horário. O banco
 *    isenta `source = 'calendly'` da recusa de sobreposição (migration 1261);
 *    se ainda assim o mesmo dono tiver outra reunião começando no MESMO
 *    instante (índice único de duplicata), a reunião entra SEM dono em vez de
 *    se perder, e a auditoria registra o conflito.
 * 5. Link de vídeo vira `video_link` SEMPRE, nunca `google_meet`: o Meet do
 *    CRM pediria um link novo ao Google (`fn_meet_stamp`) e o cliente receberia
 *    dois.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { fecharOLaco } from "@/lib/agenda/laco-do-compromisso";
import { atividadeDaTransicao, gatilhoDaTransicao, type SituacaoAnterior } from "@/lib/agenda/laco";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import { normalizePhoneBR, phoneLookupVariants } from "@/lib/channels/phone-variants";
import { logger } from "@/lib/logger";

import type { ConfiguracaoDoCalendly } from "./configuracao";
import {
  anotacaoDasRespostas,
  linkDaReuniao,
  telefoneDoConvidado,
  textoDoLocal,
  type ConvidadoDoCalendly,
  type EventoDoCalendly,
} from "./payload";

type SB = SupabaseClient;

export const ORIGEM_CALENDLY = "calendly";
const INDICE_DO_DEDUPE = "calendar_appointments_external_ref_uniq";

export interface ContextoDoCalendly {
  organizationId: string;
  config: ConfiguracaoDoCalendly;
  requestId: string;
  /** Importação inicial: não emite gatilho de automação (ver `fecharOLaco`). */
  importacao?: boolean;
}

export type ResultadoDoCalendly =
  | { acao: "criada" | "remarcada" | "cancelada"; appointmentId: string }
  | { acao: "ja_processada"; appointmentId: string | null }
  | { acao: "ignorada"; motivo: string };

function ctxDoLaco(c: ContextoDoCalendly): HandlerCtx {
  return {
    organization_id: c.organizationId,
    actor: { type: "webhook_source", id: "calendly" },
    requestId: c.requestId,
  } as HandlerCtx;
}

async function reuniaoPorRef(db: SB, org: string, ref: string) {
  const { data, error } = await db
    .from("calendar_appointments")
    .select("id, status, revision, contact_id, event_type_id, time_zone, owner_user_id")
    .eq("organization_id", org)
    .eq("source", ORIGEM_CALENDLY)
    .eq("external_ref", ref)
    .maybeSingle();
  if (error) throw new Error(`leitura_da_reuniao: ${error.message}`);
  return data as {
    id: string;
    status: string;
    revision: number;
    contact_id: string | null;
    event_type_id: string | null;
    time_zone: string;
    owner_user_id: string | null;
  } | null;
}

/** Contato da MESMA organização: e-mail, depois telefone, senão cria. Nunca anonimizado, fundido ou grupo. */
export async function resolverContato(db: SB, org: string, c: ConvidadoDoCalendly): Promise<string> {
  const email = c.email?.trim().toLowerCase() || null;
  if (email) {
    const { data } = await db
      .from("contacts")
      .select("id")
      .eq("organization_id", org)
      .eq("email_normalized", email)
      .eq("is_anonymized", false)
      .is("is_merged_into", null)
      .eq("kind", "person")
      .order("created_at", { ascending: true })
      .limit(1);
    const achado = (data as Array<{ id: string }> | null)?.[0];
    if (achado) return achado.id;
  }
  const telefone = normalizePhoneBR(telefoneDoConvidado(c));
  if (telefone) {
    const { data } = await db
      .from("contacts")
      .select("id")
      .eq("organization_id", org)
      .in("phone_number", phoneLookupVariants(telefone))
      .eq("is_anonymized", false)
      .is("is_merged_into", null)
      .eq("kind", "person")
      .order("created_at", { ascending: true })
      .limit(1);
    const achado = (data as Array<{ id: string }> | null)?.[0];
    if (achado) return achado.id;
  }
  const emailValido = email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : null;
  const { data: criado, error } = await db
    .from("contacts")
    .insert({
      organization_id: org,
      name: c.name?.trim().slice(0, 200) || emailValido || "Cliente do Calendly",
      email: emailValido,
      phone_number: telefone,
      source: ORIGEM_CALENDLY,
    })
    .select("id")
    .single();
  if (error || !criado) throw new Error(`criar_contato: ${error?.message ?? "sem_linha"}`);
  return (criado as { id: string }).id;
}

/** O anfitrião do Calendly, se for membro ativo da empresa; senão o responsável padrão. */
export async function resolverDono(db: SB, org: string, c: ConvidadoDoCalendly, padrao: string): Promise<string> {
  const emailDoAnfitriao = c.scheduled_event.event_memberships?.[0]?.user_email?.trim().toLowerCase();
  if (!emailDoAnfitriao) return padrao;
  const { data: membros } = await db
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", org)
    .is("revoked_at", null)
    .limit(200);
  for (const m of (membros as Array<{ user_id: string }> | null) ?? []) {
    try {
      const { data } = await db.auth.admin.getUserById(m.user_id);
      if (data?.user?.email?.toLowerCase() === emailDoAnfitriao) return m.user_id;
    } catch {
      // Sem a leitura do e-mail, vale o responsável padrão.
    }
  }
  return padrao;
}

function localDaReuniao(c: ConvidadoDoCalendly, tipo: { location_kind: string; location_details: string | null }) {
  const link = linkDaReuniao(c);
  if (link) return { location_kind: "video_link", meeting_url: link, location_details: null as string | null };
  const kind = tipo.location_kind === "google_meet" ? "video_link" : tipo.location_kind;
  return { location_kind: kind, meeting_url: null as string | null, location_details: textoDoLocal(c) ?? tipo.location_details };
}

async function criar(db: SB, ctx: ContextoDoCalendly, c: ConvidadoDoCalendly): Promise<ResultadoDoCalendly> {
  const org = ctx.organizationId;
  const { data: tipoData } = await db
    .from("calendar_event_types")
    .select("id, name, location_kind, location_details, service_enabled")
    .eq("organization_id", org)
    .eq("id", ctx.config.event_type_id)
    .maybeSingle();
  const tipo = tipoData as {
    id: string;
    name: string;
    location_kind: string;
    location_details: string | null;
    service_enabled: boolean | null;
  } | null;
  if (!tipo || tipo.service_enabled) {
    void audit({
      action: "calendly.booking_skipped",
      organizationId: org,
      requestId: ctx.requestId,
      metadata: { motivo: tipo ? "tipo_de_servico" : "tipo_inexistente" },
    });
    return { acao: "ignorada", motivo: tipo ? "tipo_de_servico" : "tipo_inexistente" };
  }

  const contactId = await resolverContato(db, org, c);
  const donoId = await resolverDono(db, org, c, ctx.config.owner_user_id);
  const local = localDaReuniao(c, tipo);
  const linha = {
    organization_id: org,
    event_type_id: tipo.id,
    title: c.scheduled_event.name?.trim().slice(0, 200) || tipo.name,
    starts_at: new Date(c.scheduled_event.start_time).toISOString(),
    ends_at: new Date(c.scheduled_event.end_time).toISOString(),
    time_zone: c.timezone?.trim() || "America/Sao_Paulo",
    status: "confirmed",
    owner_user_id: donoId as string | null,
    contact_id: contactId,
    ...local,
    notes: anotacaoDasRespostas(c),
    created_by_kind: "contact",
    source: ORIGEM_CALENDLY,
    external_ref: c.uri,
  };

  let r = await db.from("calendar_appointments").insert(linha).select("id, time_zone").single();
  let semDono = false;
  if (r.error) {
    const msg = `${r.error.message ?? ""} ${(r.error as { details?: string }).details ?? ""}`;
    if (r.error.code === "23505" && msg.includes(INDICE_DO_DEDUPE)) {
      const existente = await reuniaoPorRef(db, org, c.uri);
      return { acao: "ja_processada", appointmentId: existente?.id ?? null };
    }
    if (r.error.code === "23505" || r.error.code === "23P01") {
      semDono = true;
      r = await db
        .from("calendar_appointments")
        .insert({ ...linha, owner_user_id: null })
        .select("id, time_zone")
        .single();
    }
    if (r.error) throw new Error(`criar_reuniao: ${r.error.code ?? ""} ${r.error.message}`);
  }
  const criado = r.data as { id: string; time_zone: string };

  await fecharOLaco(db, ctxDoLaco(ctx), {
    appointmentId: criado.id,
    contactId,
    atividade: atividadeDaTransicao(null, "confirmed"),
    gatilho: gatilhoDaTransicao(null, "confirmed"),
    transicao: "confirmed",
    fusoDoCompromisso: criado.time_zone,
    nomeDoTipo: tipo.name,
    autor: "contact",
    etapaId: ctx.config.etapa_ao_agendar_id,
    emitirGatilho: !ctx.importacao,
  });
  void audit({
    action: "calendly.appointment_created",
    organizationId: org,
    resourceType: "calendar_appointment",
    resourceId: criado.id,
    requestId: ctx.requestId,
    metadata: { importacao: !!ctx.importacao, sem_dono_por_conflito: semDono },
  });
  return { acao: "criada", appointmentId: criado.id };
}

async function remarcar(
  db: SB,
  ctx: ContextoDoCalendly,
  c: ConvidadoDoCalendly,
  anterior: NonNullable<Awaited<ReturnType<typeof reuniaoPorRef>>>,
): Promise<ResultadoDoCalendly> {
  const org = ctx.organizationId;
  const { data: tipoData } = await db
    .from("calendar_event_types")
    .select("name, location_kind, location_details")
    .eq("organization_id", org)
    .eq("id", anterior.event_type_id ?? ctx.config.event_type_id)
    .maybeSingle();
  const tipo = (tipoData as { name: string; location_kind: string; location_details: string | null } | null) ?? {
    name: "Reunião",
    location_kind: "video_link",
    location_details: null,
  };
  const patch = {
    starts_at: new Date(c.scheduled_event.start_time).toISOString(),
    ends_at: new Date(c.scheduled_event.end_time).toISOString(),
    time_zone: c.timezone?.trim() || anterior.time_zone,
    status: "confirmed",
    cancelled_at: null,
    cancellation_reason: null,
    external_ref: c.uri,
    ...localDaReuniao(c, tipo),
  };
  const { data, error } = await db
    .from("calendar_appointments")
    .update(patch)
    .eq("organization_id", org)
    .eq("id", anterior.id)
    .select("id, time_zone")
    .maybeSingle();
  if (error) throw new Error(`remarcar_reuniao: ${error.code ?? ""} ${error.message}`);
  if (!data) return { acao: "ignorada", motivo: "reuniao_sumiu" };

  const de: SituacaoAnterior = anterior.status === "pending" ? "pending" : "confirmed";
  await fecharOLaco(db, ctxDoLaco(ctx), {
    appointmentId: anterior.id,
    contactId: anterior.contact_id,
    atividade: atividadeDaTransicao(de, "rescheduled"),
    gatilho: gatilhoDaTransicao(de, "rescheduled"),
    transicao: "rescheduled",
    fusoDoCompromisso: (data as { time_zone: string }).time_zone,
    nomeDoTipo: tipo.name,
    autor: "contact",
    emitirGatilho: !ctx.importacao,
  });
  void audit({
    action: "calendly.appointment_rescheduled",
    organizationId: org,
    resourceType: "calendar_appointment",
    resourceId: anterior.id,
    requestId: ctx.requestId,
    metadata: { reaberta: anterior.status === "cancelled" },
  });
  return { acao: "remarcada", appointmentId: anterior.id };
}

async function cancelar(db: SB, ctx: ContextoDoCalendly, c: ConvidadoDoCalendly): Promise<ResultadoDoCalendly> {
  const org = ctx.organizationId;
  if (c.rescheduled) return { acao: "ignorada", motivo: "remarcacao" };
  const atual = await reuniaoPorRef(db, org, c.uri);
  if (!atual) return { acao: "ignorada", motivo: "reuniao_inexistente" };
  if (atual.status === "cancelled") return { acao: "ja_processada", appointmentId: atual.id };

  const motivo = c.cancellation?.reason?.trim() || "Cancelada no Calendly";
  const { error } = await db.rpc("fn_appointment_change", {
    p_org: org,
    p_id: atual.id,
    p_revision: atual.revision,
    p_patch: { status: "cancelled", cancellation_reason: motivo.slice(0, 500) },
  });
  if (error) throw new Error(`cancelar_reuniao: ${error.code ?? ""} ${error.message}`);

  const { data: tipoData } = await db
    .from("calendar_event_types")
    .select("name")
    .eq("organization_id", org)
    .eq("id", atual.event_type_id ?? "")
    .maybeSingle();
  const de: SituacaoAnterior = atual.status === "pending" ? "pending" : "confirmed";
  await fecharOLaco(db, ctxDoLaco(ctx), {
    appointmentId: atual.id,
    contactId: atual.contact_id,
    atividade: atividadeDaTransicao(de, "cancelled"),
    gatilho: gatilhoDaTransicao(de, "cancelled"),
    transicao: "cancelled",
    fusoDoCompromisso: atual.time_zone,
    nomeDoTipo: (tipoData as { name?: string } | null)?.name ?? "Reunião",
    autor: "contact",
    etapaId: ctx.config.etapa_ao_cancelar_id,
  });
  void audit({
    action: "calendly.appointment_cancelled",
    organizationId: org,
    resourceType: "calendar_appointment",
    resourceId: atual.id,
    requestId: ctx.requestId,
    metadata: { canceler_type: c.cancellation?.canceler_type ?? null },
  });
  return { acao: "cancelada", appointmentId: atual.id };
}

export async function processarAvisoDoCalendly(
  db: SB,
  ctx: ContextoDoCalendly,
  evento: EventoDoCalendly,
  convidado: ConvidadoDoCalendly,
): Promise<ResultadoDoCalendly> {
  if (evento === "invitee.canceled") return cancelar(db, ctx, convidado);

  const jaExiste = await reuniaoPorRef(db, ctx.organizationId, convidado.uri);
  if (jaExiste) return { acao: "ja_processada", appointmentId: jaExiste.id };

  if (convidado.old_invitee) {
    const anterior = await reuniaoPorRef(db, ctx.organizationId, convidado.old_invitee);
    if (anterior) return remarcar(db, ctx, convidado, anterior);
    logger.info("[calendly] remarcação sem a reunião anterior; criando a nova", {
      organization_id: ctx.organizationId,
    });
  }
  return criar(db, ctx, convidado);
}
