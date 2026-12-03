/**
 * GET /api/v1/tag-suggestions — as etiquetas que o agente de IA quis pôr e
 * esperam a equipe (C20 do v49, migration 1046), mais as últimas decididas.
 *
 * É a segunda fonte de IA › Sugestões: a etiqueta não marcada "IA aplica
 * sozinha" na tela Etiquetas vira sugestão aqui em vez de ser gravada.
 *
 * Tenancy: client da SESSÃO (RLS `tenant_isolation_ai_tag_suggestions_select`) e
 * `organization_id` da sessão como filtro adicional. Ver é contexto de trabalho
 * (viewer); decidir exige `agent` (POST .../[id]).
 *
 * Só sai a sugestão cujo alvo a sessão enxerga (RLS do alvo, `visibility_mode`);
 * essa leitura não é acessória. Os rótulos de agente e de quem decidiu são:
 * falha em qualquer um deixa o campo nulo e a lista sai do mesmo jeito.
 */
import { randomUUID } from "node:crypto";

import { ok, falhaInterna } from "@/lib/api/wrappers";
import { isServiceRoleConfigured } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { nomesDosAgentes } from "@/lib/ai/agente-da-linha";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const LIMITE_PENDENTES = 200;
const LIMITE_HISTORICO = 50;

export interface SugestaoDeEtiqueta {
  id: string;
  tag: string;
  alvo: "contact" | "lead" | "conversation";
  alvo_id: string;
  /** Nome do contato, título do negócio ou contato da conversa; `null` se não lido. */
  alvo_rotulo: string | null;
  status: "pending" | "accepted" | "dismissed";
  proposed_at: string;
  decided_at: string | null;
  decided_by: string | null;
  agent_name: string | null;
}

interface Linha {
  id: string;
  tag: string;
  contact_id: string | null;
  lead_id: string | null;
  conversation_id: string | null;
  status: SugestaoDeEtiqueta["status"];
  proposed_at: string;
  decided_at: string | null;
  decided_by_user_id: string | null;
  proposed_by_agent_id: string | null;
}

const COLUNAS =
  "id, tag, contact_id, lead_id, conversation_id, status, proposed_at, decided_at, decided_by_user_id, proposed_by_agent_id";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "leads" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const supabase = await createClient();

  const [pendentesRes, historicoRes] = await Promise.all([
    supabase
      .from("ai_tag_suggestions")
      .select(COLUNAS)
      .eq("organization_id", orgId)
      .eq("status", "pending")
      .order("proposed_at", { ascending: true })
      .limit(LIMITE_PENDENTES),
    supabase
      .from("ai_tag_suggestions")
      .select(COLUNAS)
      .eq("organization_id", orgId)
      .neq("status", "pending")
      .order("decided_at", { ascending: false })
      .limit(LIMITE_HISTORICO),
  ]);
  if (pendentesRes.error) return falhaInterna("internal", pendentesRes.error, { requestId });
  if (historicoRes.error) return falhaInterna("internal", historicoRes.error, { requestId });
  const linhas = [...((pendentesRes.data ?? []) as Linha[]), ...((historicoRes.data ?? []) as Linha[])];

  // ⚠️ SÓ O QUE A SESSÃO ENXERGA. A RLS de `ai_tag_suggestions` isola a
  // organização, não o alvo: num `visibility_mode` "só os seus", um atendente
  // veria a sugestão (e o nome do contato) do negócio do colega. Cada alvo é lido
  // pelo client da SESSÃO — a RLS de `crm_leads`/`conversations`/`contacts` aplica
  // o modo —, e a sugestão de alvo que não voltou sai da lista. Falha aqui é falha
  // da rota (fechada): mostrar tudo seria o vazamento.
  const visiveis = new Set<string>();
  const rotulos = new Map<string, string>();
  const contatos = [...new Set(linhas.map((l) => l.contact_id).filter((x): x is string => !!x))];
  const negocios = [...new Set(linhas.map((l) => l.lead_id).filter((x): x is string => !!x))];
  const conversas = [...new Set(linhas.map((l) => l.conversation_id).filter((x): x is string => !!x))];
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
  if (negocios.length > 0) {
    const { data, error } = await supabase
      .from("crm_leads")
      .select("id, title")
      .eq("organization_id", orgId)
      .in("id", negocios);
    if (error) return falhaInterna("internal", error, { requestId });
    for (const l of (data ?? []) as Array<{ id: string; title: string | null }>) {
      visiveis.add(l.id);
      if (l.title) rotulos.set(l.id, l.title);
    }
  }
  if (conversas.length > 0) {
    const { data, error } = await supabase
      .from("conversations")
      .select("id, contacts(name, display_name)")
      .eq("organization_id", orgId)
      .in("id", conversas);
    if (error) return falhaInterna("internal", error, { requestId });
    for (const v of (data ?? []) as unknown as Array<{
      id: string;
      contacts: { name: string | null; display_name: string | null } | null;
    }>) {
      visiveis.add(v.id);
      const nome = nomeDoContato(v.contacts);
      if (nome) rotulos.set(v.id, nome);
    }
  }
  const alvoDe = (l: Linha): string => (l.lead_id ?? l.contact_id ?? l.conversation_id) as string;
  const pendentes = ((pendentesRes.data ?? []) as Linha[]).filter((l) => visiveis.has(alvoDe(l)));
  const historico = ((historicoRes.data ?? []) as Linha[]).filter((l) => visiveis.has(alvoDe(l)));
  const linhasVisiveis = [...pendentes, ...historico];

  const agentes = new Map<string, string>();
  try {
    const ids = linhasVisiveis.map((l) => l.proposed_by_agent_id).filter((x): x is string => !!x);
    for (const [id, nome] of await nomesDosAgentes(supabase, orgId, ids)) agentes.set(id, nome);
  } catch (err) {
    logger.warn("agentes das sugestões de etiqueta não lidos", { err: String(err) });
  }

  // Nome de quem decidiu: metadata do Auth, como a rota irmã (`/api/v1/leads/proposals`).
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
      logger.warn("quem decidiu as sugestões de etiqueta não lido", { err: String(err) });
    }
  }

  const mapear = (l: Linha): SugestaoDeEtiqueta => {
    const alvo: SugestaoDeEtiqueta["alvo"] = l.lead_id ? "lead" : l.contact_id ? "contact" : "conversation";
    const alvoId = (l.lead_id ?? l.contact_id ?? l.conversation_id) as string;
    return {
      id: l.id,
      tag: l.tag,
      alvo,
      alvo_id: alvoId,
      alvo_rotulo: rotulos.get(alvoId) ?? null,
      status: l.status,
      proposed_at: l.proposed_at,
      decided_at: l.decided_at,
      decided_by: l.decided_by_user_id ? (decisores.get(l.decided_by_user_id) ?? null) : null,
      agent_name: l.proposed_by_agent_id ? (agentes.get(l.proposed_by_agent_id) ?? null) : null,
    };
  };

  return ok(
    {
      pending: pendentes.map(mapear),
      history: historico.map(mapear),
    },
    { requestId },
  );
}
