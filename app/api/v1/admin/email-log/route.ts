/**
 * GET /api/v1/admin/email-log — os e-mails enviados pelo sistema (migration 1033, `email_send_log`).
 *
 * Só administrador da instalação (a tela é /admin/email). Somente leitura, então não audita nem
 * pede `requireSupportWrite`. Paginação por cursor (created_at desc, id). Na primeira página
 * (sem cursor) leva também os KPIs — enviados e falhas nos últimos 7 e 30 dias, por `count` com
 * `head: true`. KPI que falha vira `null` (logger.warn): contador acessório nunca derruba a lista.
 * O destinatário já está mascarado na gravação; o corpo nunca é guardado.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { falhaDaEscritaDePlatformAdmin, requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

const cursorSchema = z.object({ created_at: z.string().datetime({ offset: true }), id: z.string().uuid() });

function lerCursor(cursor: string): z.infer<typeof cursorSchema> | null {
  try {
    const r = cursorSchema.safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf-8")));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

type OrgDoJoin = { display_name: string | null } | { display_name: string | null }[] | null;

interface LinhaDoLog {
  id: string;
  organization_id: string | null;
  kind: string;
  to_masked: string;
  status: string;
  error_code: string | null;
  provider: string | null;
  created_at: string;
  organizations: OrgDoJoin;
}

async function contar(
  admin: ReturnType<typeof createAdminClient>,
  status: "enviado" | "falhou",
  desde: string,
): Promise<number | null> {
  try {
    const { count, error } = await admin
      .from("email_send_log")
      .select("id", { count: "exact", head: true })
      .eq("status", status)
      .gte("created_at", desde);
    if (error) {
      logger.warn("[email-log] KPI não calculado", { motivo: error.message });
      return null;
    }
    return count ?? 0;
  } catch (err) {
    logger.warn("[email-log] KPI não calculado", { motivo: err instanceof Error ? err.message : "erro" });
    return null;
  }
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  try {
    await requirePlatformAdmin();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams.entries()));
  if (!parsed.success) return fail("validation_error", "Invalid query params", 400, { requestId });
  const { cursor, limit } = parsed.data;
  const posicao = cursor ? lerCursor(cursor) : null;
  if (cursor && !posicao) return fail("validation_error", "Invalid cursor", 400, { requestId });

  const admin = createAdminClient();
  let query = admin
    .from("email_send_log")
    .select(
      "id, organization_id, kind, to_masked, status, error_code, provider, created_at, organizations!email_send_log_organization_id_fkey(display_name)",
    )
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);
  if (posicao) {
    query = query.or(
      `created_at.lt.${posicao.created_at},and(created_at.eq.${posicao.created_at},id.lt.${posicao.id})`,
    );
  }
  const { data, error } = await query;
  if (error) return fail("internal_error", "Failed to fetch email log", 500, { requestId });

  const linhas = (data ?? []) as unknown as LinhaDoLog[];
  const has_more = linhas.length > limit;
  const pagina = has_more ? linhas.slice(0, limit) : linhas;
  const ultimo = pagina[pagina.length - 1];
  const proximo =
    has_more && ultimo
      ? Buffer.from(JSON.stringify({ created_at: ultimo.created_at, id: ultimo.id })).toString("base64url")
      : null;

  let kpis: Record<string, number | null> | null = null;
  if (!cursor) {
    const agora = Date.now();
    const desde7 = new Date(agora - 7 * 86_400_000).toISOString();
    const desde30 = new Date(agora - 30 * 86_400_000).toISOString();
    const [enviados_7d, falhas_7d, enviados_30d, falhas_30d] = await Promise.all([
      contar(admin, "enviado", desde7),
      contar(admin, "falhou", desde7),
      contar(admin, "enviado", desde30),
      contar(admin, "falhou", desde30),
    ]);
    kpis = { enviados_7d, falhas_7d, enviados_30d, falhas_30d };
  }

  const corpo = pagina.map(({ organizations, ...l }) => {
    const org = Array.isArray(organizations) ? organizations[0] : organizations;
    return { ...l, empresa: org?.display_name ?? null };
  });

  return ok(corpo, { requestId, meta: { has_more, cursor: proximo, ...(kpis ? { kpis } : {}) } });
}
