/**
 * GET /api/v1/ai/tool-confirmations — as chamadas de ferramenta que o agente de IA quis fazer
 * e esperam a equipe (Leva 4, migration 1049), mais as últimas decididas.
 *
 * É a terceira fonte de IA › Sugestões: a ferramenta marcada "pede confirmação" em IA › Ações
 * não executa no turno; a chamada vira pendente aqui.
 *
 * Tenancy: client da SESSÃO (RLS `tenant_isolation_ai_tool_confirmations_select`) e
 * `organization_id` da sessão como filtro adicional. Ver é contexto de trabalho (viewer);
 * decidir exige `manager` (POST .../[id]) e a tela recebe `pode_decidir`.
 *
 * Só sai a chamada cujo contato a sessão enxerga (RLS de `contacts`, `visibility_mode`). Chamada
 * sem contato (turno sem cliente) é da organização inteira. Clone sem a 1049: lista vazia.
 */
import { randomUUID } from "node:crypto";

import { ok, falhaInterna } from "@/lib/api/wrappers";
import { isServiceRoleConfigured } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { ROLE_RANK } from "@/lib/auth/types";
import { nomesDosAgentes } from "@/lib/ai/agente-da-linha";
import { rotuloDaFerramenta } from "@/lib/ai/confirmacao/ferramentas";
import { ehTabelaAusente } from "@/lib/ai/confirmacao/pendentes";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const LIMITE_PENDENTES = 200;
const LIMITE_HISTORICO = 50;

export interface ConfirmacaoDeFerramenta {
  id: string;
  tool_name: string;
  /** "Mover oportunidade de etapa" — o rótulo do catálogo. */
  rotulo: string;
  /** Os argumentos que rodam na aprovação, como a tela deve mostrá-los. */
  args: Record<string, unknown>;
  /** A revisão que a tela devolve ao aprovar (sha256 dos argumentos). */
  revisao: string;
  contato: string | null;
  status: "pending" | "approved" | "dismissed" | "failed";
  resultado_codigo: string | null;
  proposed_at: string;
  decided_at: string | null;
  decided_by: string | null;
  agent_name: string | null;
}

interface Linha {
  id: string;
  tool_name: string;
  args: Record<string, unknown> | null;
  args_hash: string;
  contact_id: string | null;
  status: ConfirmacaoDeFerramenta["status"];
  resultado_codigo: string | null;
  proposed_at: string;
  decided_at: string | null;
  decided_by_user_id: string | null;
  proposed_by_agent_id: string | null;
}

const COLUNAS =
  "id, tool_name, args, args_hash, contact_id, status, resultado_codigo, proposed_at, decided_at, decided_by_user_id, proposed_by_agent_id";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "leads" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const podeDecidir = ROLE_RANK[authz.org.role] >= ROLE_RANK.manager;
  const supabase = await createClient();

  const [pendentesRes, historicoRes] = await Promise.all([
    supabase
      .from("ai_tool_confirmations")
      .select(COLUNAS)
      .eq("organization_id", orgId)
      .eq("status", "pending")
      .order("proposed_at", { ascending: true })
      .limit(LIMITE_PENDENTES),
    supabase
      .from("ai_tool_confirmations")
      .select(COLUNAS)
      .eq("organization_id", orgId)
      .neq("status", "pending")
      .order("decided_at", { ascending: false })
      .limit(LIMITE_HISTORICO),
  ]);
  if (ehTabelaAusente(pendentesRes.error) || ehTabelaAusente(historicoRes.error)) {
    return ok({ pending: [], history: [], pode_decidir: podeDecidir }, { requestId });
  }
  if (pendentesRes.error) return falhaInterna("internal", pendentesRes.error, { requestId });
  if (historicoRes.error) return falhaInterna("internal", historicoRes.error, { requestId });
  const linhas = [...((pendentesRes.data ?? []) as Linha[]), ...((historicoRes.data ?? []) as Linha[])];

  // ⚠️ SÓ O QUE A SESSÃO ENXERGA: a RLS da tabela isola a organização, não o contato. Falha
  // aqui é falha da rota (fechada): mostrar tudo seria o vazamento.
  const visiveis = new Set<string>();
  const rotulos = new Map<string, string>();
  const contatos = [...new Set(linhas.map((l) => l.contact_id).filter((x): x is string => !!x))];
  if (contatos.length > 0) {
    const { data, error } = await supabase
      .from("contacts")
      .select("id, name, display_name")
      .eq("organization_id", orgId)
      .in("id", contatos);
    if (error) return falhaInterna("internal", error, { requestId });
    for (const c of (data ?? []) as Array<{ id: string; name: string | null; display_name: string | null }>) {
      visiveis.add(c.id);
      const nome = nomeDoContato(c);
      if (nome) rotulos.set(c.id, nome);
    }
  }
  const visivel = (l: Linha) => l.contact_id === null || visiveis.has(l.contact_id);
  const pendentes = ((pendentesRes.data ?? []) as Linha[]).filter(visivel);
  const historico = ((historicoRes.data ?? []) as Linha[]).filter(visivel);
  const linhasVisiveis = [...pendentes, ...historico];

  const agentes = new Map<string, string>();
  try {
    const ids = linhasVisiveis.map((l) => l.proposed_by_agent_id).filter((x): x is string => !!x);
    for (const [id, nome] of await nomesDosAgentes(supabase, orgId, ids)) agentes.set(id, nome);
  } catch (err) {
    logger.warn("agentes das confirmações de ferramenta não lidos", { err: String(err) });
  }

  const decisores = new Map<string, string>();
  const userIds = [...new Set(linhasVisiveis.map((l) => l.decided_by_user_id).filter((x): x is string => !!x))];
  if (userIds.length > 0 && isServiceRoleConfigured()) {
    try {
      const admin = createAdminClient();
      await Promise.all(
        userIds.map(async (uid) => {
          const { data } = await admin.auth.admin.getUserById(uid);
          const nome = data?.user?.user_metadata?.full_name as string | undefined;
          if (nome) decisores.set(uid, nome);
        }),
      );
    } catch (err) {
      logger.warn("quem decidiu as confirmações de ferramenta não lido", { err: String(err) });
    }
  }

  const mapear = (l: Linha): ConfirmacaoDeFerramenta => ({
    id: l.id,
    tool_name: l.tool_name,
    rotulo: rotuloDaFerramenta(l.tool_name),
    args: l.args ?? {},
    revisao: l.args_hash,
    contato: l.contact_id ? (rotulos.get(l.contact_id) ?? null) : null,
    status: l.status,
    resultado_codigo: l.resultado_codigo,
    proposed_at: l.proposed_at,
    decided_at: l.decided_at,
    decided_by: l.decided_by_user_id ? (decisores.get(l.decided_by_user_id) ?? null) : null,
    agent_name: l.proposed_by_agent_id ? (agentes.get(l.proposed_by_agent_id) ?? null) : null,
  });

  return ok(
    { pending: pendentes.map(mapear), history: historico.map(mapear), pode_decidir: podeDecidir },
    { requestId },
  );
}
