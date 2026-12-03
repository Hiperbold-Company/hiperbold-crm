/**
 * Rótulos dos ids nos argumentos de uma ação pendente (Leva 4): a equipe aprova lendo
 * "Negócio: Maria — Proposta" e "Etapa: Fechamento", não um UUID. O id fica como detalhe.
 *
 * Tudo resolvido NA ORGANIZAÇÃO da sessão: negócio, etapa, funil e contato pelo client da
 * sessão (RLS) com `organization_id` filtrado; agente pela mesma regra de `nomesDosAgentes`;
 * pessoa da equipe só se for MEMBRO da organização (o argumento é texto do modelo: um UUID de
 * usuário de outra organização nunca vira nome aqui). Id que não resolve fica sem rótulo.
 *
 * Nunca lança: falha de leitura = sem rótulo (a tela mostra o id, como antes).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { nomesDosAgentes } from "@/lib/ai/agente-da-linha";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { isServiceRoleConfigured } from "@/lib/audit";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TipoDoId = "negocio" | "etapa" | "funil" | "contato" | "pessoa" | "agente";

/** Qual tabela responde por cada nome de argumento. Nome fora daqui não é resolvido. */
export const TIPO_DO_ARGUMENTO: Readonly<Record<string, TipoDoId>> = {
  lead_id: "negocio",
  stage_id: "etapa",
  to_stage_id: "etapa",
  from_stage_id: "etapa",
  default_stage_id: "etapa",
  move_leads_to_stage_id: "etapa",
  pipeline_id: "funil",
  default_pipeline_id: "funil",
  contact_id: "contato",
  owner_user_id: "pessoa",
  user_id: "pessoa",
  to_user_id: "pessoa",
  target_user_id: "pessoa",
  assigned_to_user_id: "pessoa",
  assigned_to: "pessoa",
  agent_id: "agente",
  owner_agent_id: "agente",
  fallback_agent_id: "agente",
};

export function ehUuid(valor: unknown): valor is string {
  return typeof valor === "string" && UUID.test(valor);
}

/** Os ids de cada tipo citados nos argumentos (só os de nome conhecido e forma de UUID). */
export function idsPorTipo(argumentos: Array<Record<string, unknown>>): Map<TipoDoId, Set<string>> {
  const porTipo = new Map<TipoDoId, Set<string>>();
  for (const args of argumentos) {
    for (const [chave, valor] of Object.entries(args)) {
      const tipo = TIPO_DO_ARGUMENTO[chave];
      if (!tipo || !ehUuid(valor)) continue;
      const conjunto = porTipo.get(tipo) ?? new Set<string>();
      conjunto.add(valor.toLowerCase());
      porTipo.set(tipo, conjunto);
    }
  }
  return porTipo;
}

/** id (minúsculo) → rótulo legível. */
export type RotulosDosIds = Map<string, string>;

/** Os rótulos de UMA linha: nome do argumento → rótulo, só para o que resolveu. */
export function rotulosDaLinha(args: Record<string, unknown>, rotulos: RotulosDosIds): Record<string, string> {
  const saida: Record<string, string> = {};
  for (const [chave, valor] of Object.entries(args)) {
    if (!TIPO_DO_ARGUMENTO[chave] || !ehUuid(valor)) continue;
    const r = rotulos.get(valor.toLowerCase());
    if (r) saida[chave] = r;
  }
  return saida;
}

export async function resolverRotulosDosIds(
  supabase: SupabaseClient,
  organizationId: string,
  argumentos: Array<Record<string, unknown>>,
): Promise<RotulosDosIds> {
  const rotulos: RotulosDosIds = new Map();
  const porTipo = idsPorTipo(argumentos);
  const lista = (t: TipoDoId) => [...(porTipo.get(t) ?? [])];

  const porTabela = async (tabela: string, colunas: string, ids: string[], nome: (l: Record<string, unknown>) => string | null) => {
    if (ids.length === 0) return;
    const { data, error } = await supabase.from(tabela).select(colunas).eq("organization_id", organizationId).in("id", ids);
    if (error) {
      logger.warn("rótulos dos argumentos não lidos", { tabela, code: error.code ?? null });
      return;
    }
    for (const l of (data ?? []) as unknown as Array<Record<string, unknown>>) {
      const r = nome(l);
      if (r) rotulos.set(String(l.id).toLowerCase(), r);
    }
  };

  try {
    await Promise.all([
      porTabela("crm_leads", "id, title", lista("negocio"), (l) => (typeof l.title === "string" && l.title.trim() ? l.title : null)),
      porTabela("crm_stages", "id, name", lista("etapa"), (l) => (typeof l.name === "string" ? l.name : null)),
      porTabela("crm_pipelines", "id, name", lista("funil"), (l) => (typeof l.name === "string" ? l.name : null)),
      porTabela("contacts", "id, name, display_name", lista("contato"), (l) =>
        nomeDoContato(l as { name: string | null; display_name: string | null }),
      ),
      (async () => {
        const ids = lista("agente");
        if (ids.length === 0) return;
        for (const [id, nome] of await nomesDosAgentes(supabase, organizationId, ids)) rotulos.set(id.toLowerCase(), nome);
      })(),
      (async () => {
        const ids = lista("pessoa");
        if (ids.length === 0 || !isServiceRoleConfigured()) return;
        // Só membros da organização: o id veio do modelo.
        const { data, error } = await createAdminClient()
          .from("user_organizations")
          .select("user_id")
          .eq("organization_id", organizationId)
          .in("user_id", ids);
        if (error) return;
        const membros = ((data ?? []) as Array<{ user_id: string }>).map((m) => m.user_id);
        for (const [id, nome] of await nomesDosAtendentes(membros)) if (nome) rotulos.set(id.toLowerCase(), nome);
      })(),
    ]);
  } catch (err) {
    logger.warn("rótulos dos argumentos falharam", { erro: err instanceof Error ? err.message : String(err) });
  }
  return rotulos;
}
