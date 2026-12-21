/**
 * O NÚCLEO da listagem de tenants — a ÚNICA resposta para a pergunta "quais
 * instalações existem, filtradas assim" (issue #2777).
 *
 * ─── Por que isto saiu da rota ─────────────────────────────────────────────
 *
 * A rota `GET /api/v1/admin/tenants` e a rota `GET /api/v1/admin/tenants/export`
 * precisam devolver o MESMO conjunto para a MESMA query. Duas cópias do `WHERE`
 * seriam o anti-pattern nº 2 do CLAUDE.md (duplicação sem source of truth
 * declarado) com consequência medida: um filtro consertado num arquivo e não no
 * outro, e o arquivo CSV passando a mentir sobre o que a tela mostra — sem que
 * nenhum dos dois testes ficasse vermelho.
 *
 * Da mesma ideia de `app/api/v1/contacts/_handler.ts`: quem lê é UM, e a rota
 * de export é só outro formato de escrita do mesmo leitor.
 *
 * ─── O que NÃO muda ────────────────────────────────────────────────────────
 *
 * Nada. É o mesmo código que estava no `GET` da listagem, movido: mesmos
 * predicados (`onboarding` é estado DERIVADO, `q` é `ilike` em três colunas),
 * ordenação alfabética (`display_name`, desempate `id`; pedido do dono, antes era `created_at` desc), paginação por cursor (display_name, id) e
 * mesmo `limit + 1` que prova `has_more`.
 */
import { z } from "zod";

import type { AdminTenantRow } from "@/hooks/useAdminTenants";
import { escaparLike } from "@/lib/contacts/consulta";
import type { createAdminClient } from "@/lib/supabase/admin";

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

export const querySchema = z.object({
  q: z.string().optional(),
  status: z.enum(["active", "suspended", "onboarding", "redacted"]).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export type StatusDeTenant = z.infer<typeof querySchema>["status"];

export interface FiltrosDeTenants {
  q?: string;
  status?: StatusDeTenant;
  cursor?: string;
  limit: number;
}

// ---------------------------------------------------------------------------
// Cursor helpers
// ---------------------------------------------------------------------------

interface CursorPayload {
  display_name: string;
  id: string;
}

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

/** Forma de uuid. O `id` do cursor entra cru no filtro, então nada além disso passa. */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function decodeCursor(cursor: string): CursorPayload | null {
  try {
    const p = JSON.parse(Buffer.from(cursor, "base64url").toString("utf-8")) as Partial<CursorPayload>;
    return typeof p.display_name === "string" && typeof p.id === "string" && UUID.test(p.id) ? (p as CursorPayload) : null;
  } catch {
    return null;
  }
}

/** Valor entre aspas para o `or()` do PostgREST: nome com vírgula, parêntese ou aspas não quebra o filtro. */
function entreAspas(valor: string): string {
  return `"${valor.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

// ---------------------------------------------------------------------------
// A leitura
// ---------------------------------------------------------------------------

export interface PaginaDeTenants {
  page: AdminTenantRow[];
  has_more: boolean;
  nextCursor: string | null;
  /** O erro do PostgREST, quando houver — quem chama decide o status. */
  error: { message: string } | null;
}

export async function listarTenants(
  admin: ReturnType<typeof createAdminClient>,
  filtros: FiltrosDeTenants,
): Promise<PaginaDeTenants> {
  const { q, status, cursor, limit } = filtros;
  const cursorPayload = cursor ? decodeCursor(cursor) : null;

  let query = admin
    .from("organizations")
    .select(
      `
      id,
      slug,
      display_name,
      legal_name,
      cnpj,
      status,
      onboarded_at,
      suspended_at,
      suspended_kind,
      created_at,
      user_count:user_organizations!user_organizations_organization_id_fkey(count),
      conversations_count:conversations(count)
    `,
    )
    .order("display_name", { ascending: true })
    .order("id", { ascending: true })
    .limit(limit + 1);

  if (status === "onboarding") {
    // Estado derivado: ativo no banco, onboarding ainda não concluído.
    query = query.eq("status", "active").is("onboarded_at", null);
  } else if (status) {
    query = query.eq("status", status);
  }

  if (q) {
    // Curingas do LIKE escapados E valor entre aspas: o termo é texto literal nos dois níveis.
    const termo = entreAspas(`%${escaparLike(q)}%`);
    // `slug` é citext e aceita `ilike` direto; converter o tipo no nome do campo é 400 no PostgREST.
    query = query.or(`display_name.ilike.${termo},slug.ilike.${termo},cnpj.ilike.${termo}`);
  }

  if (cursorPayload) {
    const nome = entreAspas(cursorPayload.display_name);
    query = query.or(`display_name.gt.${nome},and(display_name.eq.${nome},id.gt.${cursorPayload.id})`);
  }

  const { data, error } = await query;
  if (error) return { page: [], has_more: false, nextCursor: null, error };

  const rows = (data ?? []) as AdminTenantRow[];
  const has_more = rows.length > limit;
  const page = has_more ? rows.slice(0, limit) : rows;

  const lastRow = page.at(-1);
  const nextCursor =
    has_more && lastRow
      ? encodeCursor({ display_name: lastRow.display_name, id: lastRow.id })
      : null;

  return { page, has_more, nextCursor, error: null };
}

// ---------------------------------------------------------------------------
// Plano e conexões de cada empresa da página (só a tela; o export não usa)
// ---------------------------------------------------------------------------

/** O nome do plano que `planoDaOrganizacao` serve a quem nunca teve contrato gravado. */
const PLANO_SEM_CONTRATO = "Ilimitado";

/** Provider que é ligação, não número conectado (mesma régua de `lib/cobranca/uso.ts`). */
const PROVIDER_DE_LIGACAO = "wacalls";

interface ContratoComPlano {
  organization_id: string;
  status: string;
  billing_plans: { name: string } | { name: string }[] | null;
}

/** Tamanho da página de leitura dos canais: abaixo do teto de linhas por resposta do PostgREST. */
const PAGINA_DE_CANAIS = 1000;
/** Defesa contra laço: 50 mil canais conectados numa página de empresas já seria absurdo. */
const MAX_PAGINAS_DE_CANAIS = 50;

/**
 * Canais conectados das empresas, PAGINADOS por `range` (ordem estável por id):
 * uma resposta única seria cortada em silêncio no teto de linhas do PostgREST
 * e a contagem sairia menor que a real.
 */
async function lerCanaisConectados(
  admin: ReturnType<typeof createAdminClient>,
  ids: string[],
): Promise<{ data: Array<{ organization_id: string }>; error: { message: string } | null }> {
  const todas: Array<{ organization_id: string }> = [];
  for (let pagina = 0; pagina < MAX_PAGINAS_DE_CANAIS; pagina += 1) {
    const de = pagina * PAGINA_DE_CANAIS;
    const { data, error } = await admin
      .from("channel_sessions")
      .select("id, organization_id")
      .in("organization_id", ids)
      .eq("status", "WORKING")
      .is("archived_at", null)
      .neq("provider", PROVIDER_DE_LIGACAO)
      .order("id", { ascending: true })
      .range(de, de + PAGINA_DE_CANAIS - 1);
    if (error) return { data: [], error };
    const linhas = (data ?? []) as Array<{ organization_id: string }>;
    todas.push(...linhas);
    if (linhas.length < PAGINA_DE_CANAIS) return { data: todas, error: null };
  }
  return { data: [], error: { message: "teto de páginas de canais atingido" } };
}

/**
 * Acrescenta `plan_name` e `connections_count` às empresas de UMA página, com
 * DUAS consultas em lote (nunca uma por empresa). O plano vem do contrato em
 * `billing_contracts` (a mesma fonte de `planoDaOrganizacao`, D-227); sem
 * contrato é o Ilimitado, como lá. Conexão = canal `WORKING` e não arquivado.
 * Erro de leitura NÃO derruba a listagem: o campo fica `null`/ausente e a
 * tela mostra "—". `organization_id` vem das próprias linhas da página.
 */
export async function enriquecerTenants(
  admin: ReturnType<typeof createAdminClient>,
  page: AdminTenantRow[],
): Promise<AdminTenantRow[]> {
  if (page.length === 0) return page;
  const ids = page.map((p) => p.id);

  const [contratos, canais] = await Promise.all([
    admin.from("billing_contracts").select("organization_id, status, billing_plans(name)").in("organization_id", ids),
    lerCanaisConectados(admin, ids),
  ]);

  const planoPorOrg = new Map<string, string>();
  const statusPorOrg = new Map<string, string>();
  for (const c of (contratos.data ?? []) as unknown as ContratoComPlano[]) {
    const plano = Array.isArray(c.billing_plans) ? c.billing_plans[0] : c.billing_plans;
    statusPorOrg.set(c.organization_id, c.status);
    if (plano?.name) planoPorOrg.set(c.organization_id, plano.name);
  }
  const conexoesPorOrg = new Map<string, number>();
  for (const c of (canais.data ?? []) as Array<{ organization_id: string }>) {
    conexoesPorOrg.set(c.organization_id, (conexoesPorOrg.get(c.organization_id) ?? 0) + 1);
  }

  return page.map((org) => ({
    ...org,
    plan_name: contratos.error ? null : (planoPorOrg.get(org.id) ?? PLANO_SEM_CONTRATO),
    // Assinatura = `billing_contracts.status` (a mesma fonte da aba Plano do tenant); sem contrato é isenta.
    assinatura_estado: contratos.error ? null : (statusPorOrg.get(org.id) ?? "isenta"),
    assinatura_plano: contratos.error ? null : (planoPorOrg.get(org.id) ?? null),
    ...(canais.error ? {} : { connections_count: conexoesPorOrg.get(org.id) ?? 0 }),
  }));
}
