/**
 * O AVISO NA CENTRAL QUANDO UM APLICATIVO SALVA UM RASCUNHO DE AGENTE.
 *
 * Um rascunho salvo por chave de API ou pelo MCP não vai ao ar: espera alguém
 * publicar pela tela. Sem este aviso, só a auditoria sabia dele. O botão leva à
 * tela do agente, onde a caixa de publicar mostra o que mudou.
 *
 * `kind = 'other'` + `ref_kind = 'ai_agent_rascunho'`, sem migration: `ref_kind`
 * não tem CHECK. A chave do aviso é o par (`ref_kind`, id do agente), e não o
 * título, que muda com o nome do agente e com o idioma; e não `ai_agent`, que o
 * aviso de busca vazia já usa para o mesmo agente.
 *
 * Quem salva pela TELA não gera aviso. Um aviso ABERTO por agente. Aviso já
 * visto (`ack`) não cala um rascunho novo: dá lugar a outro. Publicar resolve
 * (`resolveAvisoDeRascunho`).
 *
 * NUNCA LANÇA: o rascunho já foi salvo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { InboxRefKind } from "@/lib/ai/inbox-destino";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";

const REF_KIND = "ai_agent_rascunho" satisfies InboxRefKind;

const TITULO = "Um aplicativo conectado preparou um rascunho do agente «{nome}»";
const CORPO =
  "Um aplicativo conectado a esta conta salvou um rascunho do agente «{nome}». Nada foi ao ar: abra o agente, confira o que mudou e publique se estiver de acordo.";

export interface RascunhoSalvo {
  /** De fonte confiável (sessão ou linha do token), nunca do corpo do pedido. */
  organizationId: string;
  agentId: string;
  /** Quem gravou foi uma chave de API ou um aplicativo, e não uma pessoa na tela. */
  porAplicativo: boolean;
}

async function resolver(
  admin: SupabaseClient,
  alvo: { organizationId: string; agentId: string },
  estados: Array<"open" | "ack">,
): Promise<void> {
  const { error } = await admin
    .from("agent_inbox_items")
    .update({ status: "resolved", resolved_at: new Date().toISOString() })
    .eq("organization_id", alvo.organizationId)
    .eq("ref_kind", REF_KIND)
    .eq("ref_id", alvo.agentId)
    .in("status", estados);
  if (error) throw new Error(`aviso não resolvido: ${error.message}`);
}

/**
 * Publicou: o aviso cumpriu o papel. Fica aberto só se ainda houver um rascunho
 * mais novo que a versão publicada (publicaram outra por API). Nunca lança: a
 * publicação já aconteceu.
 */
export async function resolveAvisoDeRascunho(
  admin: SupabaseClient,
  alvo: { organizationId: string; agentId: string; versionId: string },
): Promise<void> {
  try {
    const { data, error } = await admin
      .from("ai_agent_versions")
      .select("id, version_number, status")
      .eq("organization_id", alvo.organizationId)
      .eq("agent_id", alvo.agentId);
    if (error) throw new Error(`leitura das versões: ${error.message}`);
    const versoes = (data ?? []) as Array<{ id: string; version_number: number; status: string }>;
    const publicada = versoes.find((v) => v.id === alvo.versionId)?.version_number ?? Infinity;
    if (versoes.some((v) => v.status === "draft" && v.version_number > publicada)) return;
    await resolver(admin, alvo, ["open", "ack"]);
  } catch (err) {
    logger.warn("[rascunho-por-aplicativo] não resolvi o aviso na Central", {
      organizationId: alvo.organizationId,
      agentId: alvo.agentId,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
    });
  }
}

/** Abre o aviso quando o rascunho veio de um aplicativo conectado, e diz se gravou. */
export async function avisaRascunhoPorAplicativo(
  admin: SupabaseClient,
  entrada: RascunhoSalvo,
): Promise<boolean> {
  if (!entrada.porAplicativo) return false;
  try {
    // Service role bypassa RLS: o filtro de organização é manual. Agente que
    // não é desta empresa não vira aviso — nem com o nome de outra.
    const { data: agente, error: erroDoAgente } = await admin
      .from("ai_agents")
      .select("name")
      .eq("id", entrada.agentId)
      .eq("organization_id", entrada.organizationId)
      .maybeSingle();
    if (erroDoAgente) throw new Error(`leitura do agente: ${erroDoAgente.message}`);
    const nome = (agente as { name?: string | null } | null)?.name;
    if (!nome) return false;

    const idioma = await idiomaDoAviso(admin, entrada.organizationId);
    const titulo = preencher(traduzir(TITULO, idioma), { nome });

    // Ler e gravar não é atômico: dois salvamentos no mesmo instante podem abrir
    // dois avisos. Publicar resolve os dois.
    const { data: abertos, error: erroDaBusca } = await admin
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", entrada.organizationId)
      .eq("ref_kind", REF_KIND)
      .eq("ref_id", entrada.agentId)
      .eq("status", "open")
      .limit(1);
    if (erroDaBusca) throw new Error(`busca de aviso existente: ${erroDaBusca.message}`);
    if ((abertos ?? []).length > 0) return false;
    await resolver(admin, entrada, ["ack"]);

    const { error: erroDoInsert } = await admin.from("agent_inbox_items").insert({
      organization_id: entrada.organizationId,
      kind: "other",
      // Nada quebrou: há um rascunho esperando revisão.
      severity: "info",
      title: titulo,
      body: preencher(traduzir(CORPO, idioma), { nome }),
      ref_kind: REF_KIND,
      ref_id: entrada.agentId,
    });
    if (erroDoInsert) throw new Error(`aviso não entrou na Central: ${erroDoInsert.message}`);
    return true;
  } catch (err) {
    logger.warn("[rascunho-por-aplicativo] não abri o aviso na Central", {
      organizationId: entrada.organizationId,
      agentId: entrada.agentId,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
    });
    return false;
  }
}
