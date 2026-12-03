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
 * Visibilidade DENTRO da consulta, antes do limite: a policy restritiva
 * `visibilidade_por_atendente` (1049) aplica o `visibility_mode` pela conversa da linha
 * (`fn_registro_filho_visivel`), então o agent nunca recebe a chamada de conversa que não vê e o
 * limite conta só o que ele vê. Mais novas primeiro. Clone sem a 1049: lista vazia.
 *
 * Os ids dos argumentos (negócio, etapa, funil, responsável, agente) saem com o rótulo resolvido
 * na organização (`rotulos`); a pendente vencida (7 dias) sai com `vencida: true`.
 *
 * `aprovadas_no_mes`: contagem exata no banco das aprovadas no mês do fuso da organização (o
 * histórico tem teto de 50), somada na tela ao "Aceitas no mês" das próximas ações. Falha de
 * contagem = `null` (a tela omite o KPI em vez de mentir); clone sem a 1049 = 0.
 */
import { randomUUID } from "node:crypto";

import { ok, falhaInterna } from "@/lib/api/wrappers";
import { isServiceRoleConfigured } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { ROLE_RANK } from "@/lib/auth/types";
import { nomesDosAgentes } from "@/lib/ai/agente-da-linha";
import { pendenteVencida, rotuloDaFerramenta } from "@/lib/ai/confirmacao/ferramentas";
import { ehTabelaAusente } from "@/lib/ai/confirmacao/pendentes";
import { resolverRotulosDosIds, rotulosDaLinha } from "@/lib/ai/confirmacao/rotulos";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { inicioDoMesNoFuso } from "@/lib/tempo/inicio-do-periodo";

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
  /**
   * Nome do argumento → rótulo legível do id (só os que resolveram na organização). Campo
   * personalizado de `campos` vem como `campos.<chave>` → rótulo do campo da organização.
   */
  rotulos: Record<string, string>;
  /** Pendente há mais de 7 dias: aprovar não executa. */
  vencida: boolean;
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

  const [pendentesRes, historicoRes, aprovadasRes] = await Promise.all([
    supabase
      .from("ai_tool_confirmations")
      .select(COLUNAS)
      .eq("organization_id", orgId)
      .eq("status", "pending")
      .order("proposed_at", { ascending: false })
      .limit(LIMITE_PENDENTES),
    supabase
      .from("ai_tool_confirmations")
      .select(COLUNAS)
      .eq("organization_id", orgId)
      .neq("status", "pending")
      .order("decided_at", { ascending: false })
      .limit(LIMITE_HISTORICO),
    supabase
      .from("ai_tool_confirmations")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("status", "approved")
      .gte("decided_at", inicioDoMesNoFuso(new Date(), authz.org.timezone).toISOString()),
  ]);
  if (ehTabelaAusente(pendentesRes.error) || ehTabelaAusente(historicoRes.error)) {
    return ok({ pending: [], history: [], pode_decidir: podeDecidir, aprovadas_no_mes: 0 }, { requestId });
  }
  if (pendentesRes.error) return falhaInterna("internal", pendentesRes.error, { requestId });
  if (historicoRes.error) return falhaInterna("internal", historicoRes.error, { requestId });
  const pendentes = (pendentesRes.data ?? []) as Linha[];
  const historico = (historicoRes.data ?? []) as Linha[];
  const linhasVisiveis = [...pendentes, ...historico];

  const rotulos = new Map<string, string>();
  const contatos = [...new Set(linhasVisiveis.map((l) => l.contact_id).filter((x): x is string => !!x))];
  if (contatos.length > 0) {
    const { data, error } = await supabase
      .from("contacts")
      .select("id, name, display_name")
      .eq("organization_id", orgId)
      .in("id", contatos);
    if (error) return falhaInterna("internal", error, { requestId });
    for (const c of (data ?? []) as Array<{ id: string; name: string | null; display_name: string | null }>) {
      const nome = nomeDoContato(c);
      if (nome) rotulos.set(c.id, nome);
    }
  }
  const rotulosDosIds = await resolverRotulosDosIds(
    supabase,
    orgId,
    linhasVisiveis.map((l) => l.args ?? {}),
    { fuso: authz.org.timezone, idioma: authz.user.idioma },
  );
  const agora = new Date();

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
    rotulos: rotulosDaLinha(l.args ?? {}, rotulosDosIds),
    vencida: l.status === "pending" && pendenteVencida(l.proposed_at, agora),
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
    {
      pending: pendentes.map(mapear),
      history: historico.map(mapear),
      pode_decidir: podeDecidir,
      aprovadas_no_mes: aprovadasRes.error ? null : (aprovadasRes.count ?? 0),
    },
    { requestId },
  );
}
