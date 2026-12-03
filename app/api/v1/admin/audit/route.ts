import { type NextRequest } from "next/server";
import { z } from "zod";
import { falhaDaEscritaDePlatformAdmin, requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { createAdminClient } from "@/lib/supabase/admin";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { mascarar } from "@/lib/auth/mascara-de-email";
import { randomUUID } from "node:crypto";

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const querySchema = z.object({
  tenant_ids: z.string().optional(), // csv of uuids
  actor_user_id: z.string().uuid().optional(),
  actions: z.string().optional(), // csv of action codes
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// ---------------------------------------------------------------------------
// Cursor helpers
// ---------------------------------------------------------------------------

interface CursorPayload {
  created_at: string;
  id: string;
}

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

function decodeCursor(cursor: string): CursorPayload | null {
  try {
    return JSON.parse(Buffer.from(cursor, "base64url").toString("utf-8")) as CursorPayload;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Nome de quem agiu
// ---------------------------------------------------------------------------

const LOTE_DE_ATORES = 10;
/** Teto de atores resolvidos por página; os demais ficam só com o id. */
const MAX_ATORES_RESOLVIDOS = 50;

/**
 * Nome (e e-mail mascarado) dos atores DISTINTOS da página: uma leitura por
 * pessoa que aparece, não por linha, em lotes de 10 e com teto de 50 por
 * página (o mapa vive só nesta requisição; os atores além do teto ficam sem
 * nome, só com o id). A API admin do Supabase
 * não tem leitura em lote por id e o schema `auth` não é exposto ao PostgREST.
 * Falha de uma leitura deixa só aquele ator sem nome (a tela cai no id curto);
 * nunca derruba a listagem.
 */
async function nomesDosAtores(
  admin: ReturnType<typeof createAdminClient>,
  ids: Array<string | null>,
): Promise<Map<string, { nome: string | null; emailMascarado: string | null }>> {
  const distintos = [...new Set(ids.filter((i): i is string => !!i))].slice(0, MAX_ATORES_RESOLVIDOS);
  const mapa = new Map<string, { nome: string | null; emailMascarado: string | null }>();
  for (let i = 0; i < distintos.length; i += LOTE_DE_ATORES) {
    const lote = distintos.slice(i, i + LOTE_DE_ATORES);
    const lidos = await Promise.all(
      lote.map(async (id) => {
        try {
          const { data, error } = await admin.auth.admin.getUserById(id);
          if (error || !data?.user) return null;
          const meta = (data.user.user_metadata as Record<string, unknown> | null) ?? null;
          const nome = typeof meta?.full_name === "string" && meta.full_name.trim() !== "" ? meta.full_name.trim() : null;
          return [id, { nome, emailMascarado: mascarar(data.user.email) }] as const;
        } catch {
          return null;
        }
      }),
    );
    for (const l of lidos) if (l) mapa.set(l[0], l[1]);
  }
  return mapa;
}

// ---------------------------------------------------------------------------
// GET /api/v1/admin/audit
// ---------------------------------------------------------------------------

export async function GET(req: NextRequest) {
  const requestId = randomUUID();

  let adminCtx: Awaited<ReturnType<typeof requirePlatformAdmin>>;
  try {
    adminCtx = await requirePlatformAdmin();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const parsed = querySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );
  if (!parsed.success) {
    return fail("validation_error", "Invalid query params", 400, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const { tenant_ids, actor_user_id, actions, from, to, cursor, limit } = parsed.data;
  const admin = createAdminClient();
  const cursorPayload = cursor ? decodeCursor(cursor) : null;

  // Parse csv filters
  const tenantIdsArr = tenant_ids
    ? tenant_ids.split(",").map((s) => s.trim()).filter(Boolean)
    : null;
  const actionsArr = actions
    ? actions.split(",").map((s) => s.trim()).filter(Boolean)
    : null;

  let query = admin
    .from("api_audit_log")
    .select(
      `
      id,
      organization_id,
      action,
      actor_user_id,
      actor_api_token_id,
      resource_type,
      resource_id,
      metadata,
      request_id,
      created_at,
      acting_as_platform_admin,
      bypassed_rls,
      organizations!api_audit_log_organization_id_fkey (
        display_name,
        slug
      )
      `,
    )
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);

  if (tenantIdsArr && tenantIdsArr.length > 0) {
    query = query.in("organization_id", tenantIdsArr);
  }

  if (actor_user_id) {
    query = query.eq("actor_user_id", actor_user_id);
  }

  if (actionsArr && actionsArr.length > 0) {
    query = query.in("action", actionsArr);
  }

  if (from) {
    query = query.gte("created_at", from);
  }

  if (to) {
    query = query.lte("created_at", to);
  }

  if (cursorPayload) {
    query = query.or(
      `created_at.lt.${cursorPayload.created_at},and(created_at.eq.${cursorPayload.created_at},id.lt.${cursorPayload.id})`,
    );
  }

  const { data, error } = await query;

  if (error) {
    return fail("internal_error", "Query failed", 500, {
      requestId,
      details: error.message,
    });
  }

  const rows = data ?? [];
  const has_more = rows.length > limit;
  const page = has_more ? rows.slice(0, limit) : rows;

  const lastRow = page.at(-1);
  const nextCursor =
    has_more && lastRow
      ? encodeCursor({
          created_at: (lastRow as { created_at: string }).created_at,
          id: lastRow.id,
        })
      : null;

  // Lightweight audit — fire and forget
  void audit({
    action: "platform_admin.audit_listed",
    actorUserId: adminCtx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    requestId,
    metadata: {
      filters: {
        has_tenant_ids: !!tenantIdsArr,
        has_actor: !!actor_user_id,
        has_actions: !!actionsArr,
        has_from: !!from,
        has_to: !!to,
      },
      result_count: page.length,
    },
  });

  const atores = await nomesDosAtores(
    admin,
    page.map((r) => (r as { actor_user_id: string | null }).actor_user_id),
  );
  const comNome = page.map((r) => {
    const ator = atores.get((r as { actor_user_id: string | null }).actor_user_id ?? "");
    return { ...r, actor_name: ator?.nome ?? null, actor_email_masked: ator?.emailMascarado ?? null };
  });

  return ok(comNome, {
    requestId,
    meta: { has_more, cursor: nextCursor },
  });
}
