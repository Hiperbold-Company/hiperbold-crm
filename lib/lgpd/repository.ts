/**
 * LGPD data-layer helpers.
 *
 * All admin-client queries include a programmatic `organization_id` filter —
 * the service role bypasses RLS, so we enforce tenancy here (CLAUDE.md §Multi-tenancy).
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { perfilDaOrganizacao } from "@/lib/legal/perfil-do-pais";
import { fichaPrincipal } from "./ficha-principal";
import { computeDueAt } from "./sla";
import type { LgpdRequest, LgpdRequestType, LgpdScope } from "./types";

// ---------------------------------------------------------------------------
// createLgpdRequest
// ---------------------------------------------------------------------------

export interface CreateLgpdRequestInput {
  organizationId: string;
  requestType: LgpdRequestType;
  source: "nuvemshop" | "admin_panel" | "api";
  contactId?: string | null;
  externalCustomerId?: string | null;
  receivedAt: Date;
  /** Number of BR business days for SLA (e.g. 15 for redact, 7 for data export). */
  slaDays: number;
  /** Extra context to store in request_payload. */
  payload?: Record<string, unknown>;
  /** Whether this is a high-priority emergency request (drives early SLA alarms). Default false. */
  emergency?: boolean;
  /** Scope of the request: contact-level or tenant-level. Default 'contact'. */
  scope?: LgpdScope;
}

export async function createLgpdRequest(
  input: CreateLgpdRequestInput,
): Promise<{ id: string; due_at: string }> {
  const admin = createAdminClient();

  // O prazo é contado no calendário ÚTIL do PAÍS da organização (issue #1033):
  // citar a lei de um país e contar o prazo pelo feriado de outro produz um
  // documento que afirma uma data que o sistema não cumpre — é exatamente o
  // par que a issue manda andar junto. `computeDueAt` já aceitava o conjunto de
  // feriados por parâmetro; o que faltava era quem o resolvesse.
  const perfil = await perfilDaOrganizacao(admin, input.organizationId);
  const dueAt = computeDueAt(input.receivedAt, input.slaDays, new Set(perfil.calendario.feriados));

  const { data, error } = await admin
    .from("lgpd_requests")
    .insert({
      organization_id: input.organizationId,
      request_type: input.requestType,
      source: input.source,
      contact_id: input.contactId ?? null,
      external_customer_id: input.externalCustomerId ?? null,
      received_at: input.receivedAt.toISOString(),
      due_at: dueAt.toISOString(),
      status: "received",
      request_payload: input.payload ?? {},
      emergency: input.emergency ?? false,
      scope: input.scope ?? "contact",
    })
    .select("id, due_at")
    .single();

  if (error) {
    throw new Error(`[lgpd-repository] createLgpdRequest failed: ${error.message}`);
  }

  return { id: data.id, due_at: data.due_at };
}

// ---------------------------------------------------------------------------
// findLgpdRequest
// ---------------------------------------------------------------------------

export async function findLgpdRequest(
  organizationId: string,
  id: string,
): Promise<LgpdRequest | null> {
  const admin = createAdminClient();

  const { data, error } = await admin
    .from("lgpd_requests")
    .select("*")
    .eq("organization_id", organizationId) // programmatic tenant filter
    .eq("id", id)
    .maybeSingle();

  if (error) {
    throw new Error(`[lgpd-repository] findLgpdRequest failed: ${error.message}`);
  }

  return (data as LgpdRequest | null) ?? null;
}

// ---------------------------------------------------------------------------
// findContactByExternalId
// ---------------------------------------------------------------------------

const TETO_DE_FICHAS = 20;

/** A pessoa por trás das fichas achadas. Mais de uma pessoa: nenhuma, não se escolhe. */
async function principalUnica(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  fichas: Array<{ id: string }> | null,
): Promise<string | null> {
  const principais = new Set<string>();
  for (const ficha of fichas ?? []) {
    principais.add(await fichaPrincipal(admin, organizationId, ficha.id));
  }
  if (principais.size > 1) {
    console.warn("[lgpd-customer-redact] findContactByExternalId: more than one contact matches");
    return null;
  }
  return [...principais][0] ?? null;
}

/**
 * Find an internal contact by Nuvemshop customer ID stored in source_metadata.
 *
 * Nuvemshop contacts are synced with source='nuvemshop' and their customer ID
 * is stored in `source_metadata->>'nuvemshop_customer_id'`. If that lookup
 * yields nothing (contact never imported), we fall back to email match via
 * the payload (caller provides email if available).
 *
 * A ficha achada pode ter sido absorvida numa fusão: devolve a principal dela.
 *
 * L-03: returning null is valid — request is still logged. Falha de leitura não é
 * "ninguém": ela lança, para quem chama refazer em vez de fechar o pedido sem a pessoa.
 */
export async function findContactByExternalId(
  organizationId: string,
  externalCustomerId: string,
  fallbackEmail?: string | null,
): Promise<{ id: string } | null> {
  const admin = createAdminClient();

  // Primary: match by Nuvemshop customer ID stored in source_metadata
  const { data: bySourceMeta, error: err1 } = await admin
    .from("contacts")
    .select("id")
    .eq("organization_id", organizationId) // programmatic tenant filter
    .eq("source", "nuvemshop")
    .eq("source_metadata->>nuvemshop_customer_id", externalCustomerId)
    .limit(TETO_DE_FICHAS);

  if (err1) {
    throw new Error(`findContactByExternalId (source_metadata): ${err1.message}`);
  }

  const peloId = await principalUnica(admin, organizationId, bySourceMeta);
  if (peloId) return { id: peloId };

  // Fallback: match by normalized email if provided
  if (fallbackEmail) {
    const normalizedEmail = fallbackEmail.trim().toLowerCase();
    const { data: byEmail, error: err2 } = await admin
      .from("contacts")
      .select("id")
      .eq("organization_id", organizationId) // programmatic tenant filter
      .eq("email_normalized", normalizedEmail)
      .limit(TETO_DE_FICHAS);

    if (err2) {
      throw new Error(`findContactByExternalId (email): ${err2.message}`);
    }

    const peloEmail = await principalUnica(admin, organizationId, byEmail);
    if (peloEmail) return { id: peloEmail };
  }

  return null;
}
