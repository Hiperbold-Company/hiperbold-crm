/**
 * Épico Operação Visível (F1) — central de avisos do agente.
 * GET → agent_inbox_items da org (default: abertos). Abertos: os mais graves
 * primeiro e, entre iguais, os mais recentes; resolvidos/todos: mais recente
 * primeiro (é histórico, não fila).
 * Itens de plataforma (organization_id null) são do operador do sistema, não
 * do tenant — nunca entram aqui.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { avisoVisivelPara, PAPEL_MINIMO_DA_CENTRAL, resolverDestinosDosAvisos } from "@/lib/ai/inbox-destino";
import { anexarLinkDePagamento } from "@/lib/cobranca/central";
import { anexarAgenteEContato } from "@/lib/ai/inbox-alvo";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

/** Ordem da fila aberta: a camada de cima sai inteira antes da seguinte. */
const GRAVIDADES = ["critical", "warn", "info"] as const;

const querySchema = z.object({
  status: z.enum(["open", "ack", "resolved", "all"]).default("open"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole(PAPEL_MINIMO_DA_CENTRAL, { requestId, resource: "agent_inbox_items" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { org } = authz;
  // Aviso com destinatário (0689) só aparece para ele — na lista E no sino.
  const visivel = avisoVisivelPara(authz.user.id);

  const parsed = querySchema.safeParse(
    Object.fromEntries(new URL(req.url).searchParams.entries()),
  );
  if (!parsed.success) {
    return fail("validation_failed", t("Query inválida."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }
  const { status, limit } = parsed.data;

  // Os avisos são lidos com a SESSÃO: a RLS (migration 1316) deixa de fora o do cliente que não está à vista
  // de quem lê, na lista, na contagem e no mais antigo.
  const supabase = await createClient();
  const buscar = (severity?: (typeof GRAVIDADES)[number]) => {
    let query = supabase
      .from("agent_inbox_items")
      .select("id, kind, severity, title, body, ref_kind, ref_id, agent_id, contact_id, negocios, status, created_at")
      .eq("organization_id", org.orgId)
      .or(visivel)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (status !== "all") query = query.eq("status", status);
    if (severity) query = query.eq("severity", severity);
    return query;
  };
  // Ordenar em memória os N mais recentes esconderia um crítico mais antigo
  // que não coube nos N: a fila aberta é buscada POR CAMADA de gravidade.
  // ponytail: até 3×limit linhas lidas para devolver `limit`; consulta
  // sequencial que para quando enche, se um dia pesar.
  const resultados = await Promise.all(
    status === "open" ? GRAVIDADES.map((g) => buscar(g)) : [buscar()],
  );
  if (resultados.some((r) => r.error)) {
    return fail("internal_error", t("Falha ao carregar os avisos."), 500, { requestId });
  }
  const data = resultados.flatMap((r) => r.data ?? []).slice(0, limit);

  const { count: openCount, error: erroDaContagem } = await supabase
    .from("agent_inbox_items")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", org.orgId)
    .or(visivel)
    .eq("status", "open");

  // O aviso aberto mais velho (KPI "mais antigo sem decisão"): a mesma visibilidade do `open_count` —
  // sem `visivel`, a idade de um aviso endereçado a outra pessoa vazaria para quem não o vê.
  const { data: maisAntigo, error: erroDoMaisAntigo } = await supabase
    .from("agent_inbox_items")
    .select("created_at")
    .eq("organization_id", org.orgId)
    .or(visivel)
    .eq("status", "open")
    .order("created_at", { ascending: true })
    .limit(1);
  // "0 em aberto" por falha de leitura esconderia avisos que existem.
  if (erroDaContagem || erroDoMaisAntigo) {
    return fail("internal_error", t("Falha ao carregar os avisos."), 500, { requestId });
  }
  const oldestOpenAt = (maisAntigo?.[0] as { created_at?: string } | undefined)?.created_at ?? null;

  // O idioma é o de QUEM LÊ: o título do aviso de negócio parado é montado aqui, com o nome lido ao
  // vivo (o aviso guarda só o id, migration 1289).
  const comDestino = await resolverDestinosDosAvisos(
    supabase,
    org.orgId,
    org.role,
    data,
    authz.user.idioma,
  );
  // Só o que passou pela RLS acima chega aqui: o admin completa o link de pagamento e os nomes.
  const admin = createAdminClient();
  const comLink = await anexarLinkDePagamento(admin, org.orgId, org.role, comDestino);
  const items = await anexarAgenteEContato(admin, org.orgId, comLink);
  return ok({ items, open_count: openCount ?? 0, oldest_open_at: oldestOpenAt }, { requestId });
}
