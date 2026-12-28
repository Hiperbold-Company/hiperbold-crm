/**
 * O AVISO NA CENTRAL QUANDO UM APLICATIVO SALVA UM RASCUNHO DE AGENTE.
 *
 * Um rascunho salvo por chave de API ou pelo MCP não vai ao ar: espera alguém
 * publicar pela tela. Sem este aviso, só a auditoria sabia dele. O botão leva à
 * tela do agente, onde a caixa de publicar mostra o que mudou.
 *
 * `kind = 'other'` + `ref_kind = 'ai_agent'`, como `aviso-de-busca-vazia.ts`: os
 * dois já existem no banco e em `lib/ai/inbox-destino.ts`; sem migration.
 *
 * Quem salva pela TELA não gera aviso. Um aviso aberto (ou já visto) por agente:
 * o título é a chave. Resolvido, o próximo rascunho avisa de novo.
 *
 * NUNCA LANÇA: o rascunho já foi salvo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";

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

    // `ack` conta como aberto: alguém já viu e o aviso segue na Central.
    // Ler e gravar não é atômico — dois salvamentos no mesmo instante
    // podem abrir dois avisos. Se virar ruído, índice único parcial (migration).
    const { data: abertos, error: erroDaBusca } = await admin
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", entrada.organizationId)
      .eq("kind", "other")
      .eq("ref_kind", "ai_agent")
      .eq("ref_id", entrada.agentId)
      .eq("title", titulo)
      .in("status", ["open", "ack"])
      .limit(1);
    if (erroDaBusca) throw new Error(`busca de aviso existente: ${erroDaBusca.message}`);
    if ((abertos ?? []).length > 0) return false;

    const { error: erroDoInsert } = await admin.from("agent_inbox_items").insert({
      organization_id: entrada.organizationId,
      kind: "other",
      // Nada quebrou: há um rascunho esperando revisão.
      severity: "info",
      title: titulo,
      body: preencher(traduzir(CORPO, idioma), { nome }),
      ref_kind: "ai_agent",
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
