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
 * 6. TELEFONE só em E.164 com `+`: número sem DDI não vira telefone (sem
 *    telefone é melhor que o telefone de um estranho).
 * 7. CONTATO ANONIMIZADO: remarcar e cancelar a reunião dele não reabrem nada
 *    nem emitem gatilho com dado de quem pediu para ser esquecido.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { fecharOLaco } from "@/lib/agenda/laco-do-compromisso";
import { atividadeDaTransicao, gatilhoDaTransicao, type SituacaoAnterior } from "@/lib/agenda/laco";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import { ALVO_DE_VINCULO_DO_AGENDAMENTO } from "@/lib/agenda/tipos";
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
const INDICE_DE_DUPLICATA = "calendar_appointments_sem_duplicata_idx";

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

const COLUNAS_DA_REUNIAO = "id, status, revision, contact_id, event_type_id, time_zone, owner_user_id";

async function reuniaoPorRef(db: SB, org: string, ref: string, coluna: "external_ref" | "external_ref_anterior" = "external_ref") {
  const { data, error } = await db
    .from("calendar_appointments")
    .select(COLUNAS_DA_REUNIAO)
    .eq("organization_id", org)
    .eq("source", ORIGEM_CALENDLY)
    .eq(coluna, ref)
    .limit(1)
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

/** Telefone só quando vem em E.164 com `+`. Sem DDI não se adivinha o país. */
export function telefoneE164DoConvidado(c: ConvidadoDoCalendly): string | null {
  const bruto = telefoneDoConvidado(c);
  if (!bruto || !bruto.trim().startsWith("+")) return null;
  return normalizePhoneBR(bruto);
}

function ehDuplicata(e: { code?: string } | null | undefined): boolean {
  return e?.code === "23505";
}

/**
 * Contato da MESMA organização: e-mail, depois telefone, senão cria. Nunca
 * anonimizado, fundido ou grupo. `criado` diz se nasceu nesta chamada (quem
 * perde a corrida do dedupe o apaga).
 */
export async function resolverContato(db: SB, org: string, c: ConvidadoDoCalendly): Promise<{ id: string; criado: boolean }> {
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
    if (achado) return { id: achado.id, criado: false };
  }
  const telefone = telefoneE164DoConvidado(c);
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
    if (achado) return { id: achado.id, criado: false };
  }
  const emailValido = email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : null;
  const nome = c.name?.trim().slice(0, 200) || emailValido || "Cliente do Calendly";
  const inserir = (email: string | null, phone: string | null) =>
    db
      .from("contacts")
      .insert({ organization_id: org, name: nome, email, phone_number: phone, source: ORIGEM_CALENDLY })
      .select("id")
      .single();

  let r = await inserir(emailValido, telefone);
  if (ehDuplicata(r.error)) {
    // O e-mail ou o telefone já são de um contato que a busca acima não aceita
    // (fundido em outro, ou que não é pessoa). Fundido: vale o contato em que
    // ele foi fundido, se for pessoa ativa. Senão, cria sem o dado repetido —
    // um 500 aqui faria o Calendly reentregar o aviso para sempre.
    const canonico = emailValido ? await contatoCanonicoDoEmail(db, org, emailValido) : null;
    if (canonico) return { id: canonico, criado: false };
    r = await inserir(null, telefone);
    if (ehDuplicata(r.error)) r = await inserir(null, null);
  }
  if (r.error || !r.data) throw new Error(`criar_contato: ${r.error?.message ?? "sem_linha"}`);
  return { id: (r.data as { id: string }).id, criado: true };
}

async function contatoCanonicoDoEmail(db: SB, org: string, email: string): Promise<string | null> {
  const { data } = await db
    .from("contacts")
    .select("is_merged_into")
    .eq("organization_id", org)
    .eq("email_normalized", email)
    .not("is_merged_into", "is", null)
    .limit(1);
  const destino = (data as Array<{ is_merged_into: string | null }> | null)?.[0]?.is_merged_into;
  if (!destino) return null;
  const { data: alvo } = await db
    .from("contacts")
    .select("id")
    .eq("organization_id", org)
    .eq("id", destino)
    .eq("is_anonymized", false)
    .is("is_merged_into", null)
    .eq("kind", "person")
    .maybeSingle();
  return (alvo as { id: string } | null)?.id ?? null;
}

async function apagarContatoRecemCriado(db: SB, org: string, id: string): Promise<void> {
  const { error } = await db.from("contacts").delete().eq("organization_id", org).eq("id", id);
  if (error) logger.warn("[calendly] contato da corrida não foi apagado", { organization_id: org, error: error.message });
}

async function contatoAnonimizado(db: SB, org: string, contactId: string | null): Promise<boolean> {
  if (!contactId) return false;
  const { data } = await db
    .from("contacts")
    .select("is_anonymized")
    .eq("organization_id", org)
    .eq("id", contactId)
    .maybeSingle();
  return (data as { is_anonymized?: boolean } | null)?.is_anonymized === true;
}

/**
 * O anfitrião do Calendly, se for membro ativo da empresa; senão o responsável
 * padrão, se ELE for membro ativo agora; senão ninguém. Uma consulta só
 * (`fn_calendly_dono`, migration 1261): nada de ler o e-mail de cada membro.
 */
export async function resolverDono(db: SB, org: string, c: ConvidadoDoCalendly, padrao: string): Promise<string | null> {
  const emailDoAnfitriao = c.scheduled_event.event_memberships?.[0]?.user_email?.trim().toLowerCase() || null;
  const { data, error } = await db.rpc("fn_calendly_dono", { p_org: org, p_email: emailDoAnfitriao, p_padrao: padrao });
  if (error) throw new Error(`resolver_dono: ${error.message}`);
  return typeof data === "string" && data ? data : null;
}

function localDaReuniao(c: ConvidadoDoCalendly, tipo: { location_kind: string; location_details: string | null }) {
  const link = linkDaReuniao(c);
  // Na agenda, o link de vídeo mora em location_details (é o que a tela e o agente leem); meeting_url guarda o mesmo link.
  if (link) return { location_kind: "video_link", meeting_url: link, location_details: link as string | null };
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

  const contato = await resolverContato(db, org, c);
  const contactId = contato.id;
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
    external_ref_anterior: c.old_invitee ?? null,
  };

  let r = await db.from("calendar_appointments").insert(linha).select("id, time_zone").single();
  let semDono = false;
  if (r.error) {
    const msg = `${r.error.message ?? ""} ${(r.error as { details?: string }).details ?? ""}`;
    if (r.error.code === "23505" && msg.includes(INDICE_DO_DEDUPE)) {
      // Perdeu a corrida para outra entrega do mesmo aviso: o contato que ESTA
      // chamada criou não tem nada ligado e sairia duplicado.
      if (contato.criado) await apagarContatoRecemCriado(db, org, contactId);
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
  if (await contatoAnonimizado(db, org, anterior.contact_id)) return ignorarAnonimizado(ctx, anterior.id, "remarcar");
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
  const horario = {
    starts_at: new Date(c.scheduled_event.start_time).toISOString(),
    ends_at: new Date(c.scheduled_event.end_time).toISOString(),
    time_zone: c.timezone?.trim() || anterior.time_zone,
  };
  // 1) Identidade e local, que a porta do núcleo não muda: novo convidado,
  //    o anterior guardado (o `created` atrasado do antigo não recria nada).
  const identidade = { external_ref: c.uri, external_ref_anterior: c.old_invitee ?? null, ...localDaReuniao(c, tipo) };
  const reaberta = anterior.status === "cancelled";
  const { data: atualizada, error } = await db
    .from("calendar_appointments")
    .update(
      reaberta
        ? { ...identidade, ...horario, status: "confirmed", cancelled_at: null, cancellation_reason: null }
        : identidade,
    )
    .eq("organization_id", org)
    .eq("id", anterior.id)
    .select("id, revision, time_zone")
    .maybeSingle();
  if (error) throw new Error(`remarcar_reuniao: ${error.code ?? ""} ${error.message}`);
  if (!atualizada) return { acao: "ignorada", motivo: "reuniao_sumiu" };
  let fuso = (atualizada as { time_zone: string }).time_zone;

  // 2) O horário pela MESMA porta do núcleo (`fn_appointment_change`): ela
  //    cancela os follow-ups e resolve os avisos da revisão antiga. Reunião
  //    cancelada não passa por ela (a porta recusa) — volta pelo passo 1.
  if (!reaberta) {
    let revisao = (atualizada as { revision: number }).revision;
    let r = await db.rpc("fn_appointment_change", { p_org: org, p_id: anterior.id, p_revision: revisao, p_patch: horario });
    if (r.error && r.error.code === "23505" && `${r.error.message ?? ""} ${(r.error as { details?: string }).details ?? ""}`.includes(INDICE_DE_DUPLICATA)) {
      // O mesmo dono já tem reunião começando no novo instante: a remarcada
      // fica SEM dono, como no criar, em vez de se perder.
      const { data: semDono, error: e2 } = await db
        .from("calendar_appointments")
        .update({ owner_user_id: null })
        .eq("organization_id", org)
        .eq("id", anterior.id)
        .select("revision")
        .maybeSingle();
      if (e2) throw new Error(`remarcar_sem_dono: ${e2.message}`);
      revisao = (semDono as { revision: number } | null)?.revision ?? revisao;
      r = await db.rpc("fn_appointment_change", { p_org: org, p_id: anterior.id, p_revision: revisao, p_patch: horario });
    }
    if (r.error) throw new Error(`remarcar_reuniao: ${r.error.code ?? ""} ${r.error.message}`);
    fuso = ((r.data as { time_zone?: string } | null)?.time_zone ?? horario.time_zone) as string;
  }

  const de: SituacaoAnterior = anterior.status === "pending" ? "pending" : "confirmed";
  await fecharOLaco(db, ctxDoLaco(ctx), {
    appointmentId: anterior.id,
    contactId: anterior.contact_id,
    atividade: atividadeDaTransicao(de, "rescheduled"),
    gatilho: gatilhoDaTransicao(de, "rescheduled"),
    transicao: "rescheduled",
    fusoDoCompromisso: fuso,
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
    metadata: { reaberta },
  });
  return { acao: "remarcada", appointmentId: anterior.id };
}

function ignorarAnonimizado(ctx: ContextoDoCalendly, appointmentId: string, operacao: string): ResultadoDoCalendly {
  void audit({
    action: "calendly.booking_skipped",
    organizationId: ctx.organizationId,
    resourceType: "calendar_appointment",
    resourceId: appointmentId,
    requestId: ctx.requestId,
    metadata: { motivo: "contato_anonimizado", operacao },
  });
  return { acao: "ignorada", motivo: "contato_anonimizado" };
}

/** O negócio VINCULADO à reunião (`crm_lead_links`), se aberto. */
async function negocioDaReuniao(db: SB, org: string, appointmentId: string): Promise<string | null> {
  const { data } = await db
    .from("crm_lead_links")
    .select("lead_id")
    .eq("organization_id", org)
    .eq("target_kind", ALVO_DE_VINCULO_DO_AGENDAMENTO)
    .eq("target_id", appointmentId);
  const ids = ((data as Array<{ lead_id: string }> | null) ?? []).map((l) => l.lead_id).filter(Boolean);
  if (ids.length === 0) return null;
  const { data: abertos } = await db
    .from("crm_leads")
    .select("id")
    .eq("organization_id", org)
    .in("id", ids)
    .eq("status", "open")
    .limit(1);
  return (abertos as Array<{ id: string }> | null)?.[0]?.id ?? null;
}

/** O contato tem OUTRA reunião futura ativa (de qualquer origem)? */
async function temOutraReuniaoFutura(db: SB, org: string, contactId: string | null, exceto: string): Promise<boolean> {
  if (!contactId) return false;
  const { data } = await db
    .from("calendar_appointments")
    .select("id")
    .eq("organization_id", org)
    .eq("contact_id", contactId)
    .neq("id", exceto)
    .in("status", ["pending", "confirmed"])
    .gt("starts_at", new Date().toISOString())
    .limit(1);
  return ((data as unknown[] | null) ?? []).length > 0;
}

async function cancelar(db: SB, ctx: ContextoDoCalendly, c: ConvidadoDoCalendly): Promise<ResultadoDoCalendly> {
  const org = ctx.organizationId;
  if (c.rescheduled) return cancelarDaRemarcacao(db, ctx, c);
  const atual = await reuniaoPorRef(db, org, c.uri);
  if (!atual) return { acao: "ignorada", motivo: "reuniao_inexistente" };
  if (atual.status === "cancelled") return { acao: "ja_processada", appointmentId: atual.id };
  if (await contatoAnonimizado(db, org, atual.contact_id)) return ignorarAnonimizado(ctx, atual.id, "cancelar");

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
  // O negócio só vai para a etapa de cancelamento se o contato não tiver OUTRA
  // reunião marcada pela frente; e o que se move é o negócio da reunião.
  const [leadDaReuniao, outraFutura] = await Promise.all([
    negocioDaReuniao(db, org, atual.id),
    temOutraReuniaoFutura(db, org, atual.contact_id, atual.id),
  ]);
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
    leadId: leadDaReuniao,
    moverEtapa: !outraFutura,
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

/**
 * `canceled` com `rescheduled: true`. Normalmente nada a fazer: o `created`
 * novo move a linha antiga. Mas se o `created` novo chegou ANTES do `created`
 * antigo, existem DUAS linhas (a nova, que registrou `external_ref_anterior`,
 * e a antiga, criada depois) — aí a antiga é cancelada sem laço de etapa nem
 * gatilho, porque para o cliente nada foi cancelado.
 */
async function cancelarDaRemarcacao(db: SB, ctx: ContextoDoCalendly, c: ConvidadoDoCalendly): Promise<ResultadoDoCalendly> {
  const org = ctx.organizationId;
  if (!c.new_invitee) return { acao: "ignorada", motivo: "remarcacao" };
  const [antiga, nova] = await Promise.all([reuniaoPorRef(db, org, c.uri), reuniaoPorRef(db, org, c.new_invitee)]);
  if (!antiga || !nova || antiga.id === nova.id || antiga.status === "cancelled") return { acao: "ignorada", motivo: "remarcacao" };
  const { error } = await db.rpc("fn_appointment_change", {
    p_org: org,
    p_id: antiga.id,
    p_revision: antiga.revision,
    p_patch: { status: "cancelled", cancellation_reason: "Remarcada no Calendly" },
  });
  if (error) throw new Error(`cancelar_duplicada: ${error.code ?? ""} ${error.message}`);
  void audit({
    action: "calendly.appointment_cancelled",
    organizationId: org,
    resourceType: "calendar_appointment",
    resourceId: antiga.id,
    requestId: ctx.requestId,
    metadata: { motivo: "remarcacao_fora_de_ordem" },
  });
  return { acao: "cancelada", appointmentId: antiga.id };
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
  // O `created` de um convidado que JÁ foi remarcado (a reunião nova chegou
  // antes e guardou este uri como anterior): nada a criar.
  const sucessora = await reuniaoPorRef(db, ctx.organizationId, convidado.uri, "external_ref_anterior");
  if (sucessora) return { acao: "ja_processada", appointmentId: sucessora.id };

  if (convidado.old_invitee) {
    const anterior = await reuniaoPorRef(db, ctx.organizationId, convidado.old_invitee);
    if (anterior) return remarcar(db, ctx, convidado, anterior);
    logger.info("[calendly] remarcação sem a reunião anterior; criando a nova", {
      organization_id: ctx.organizationId,
    });
  }
  return criar(db, ctx, convidado);
}
