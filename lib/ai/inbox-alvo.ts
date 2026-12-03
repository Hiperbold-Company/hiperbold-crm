/**
 * Central de alertas — "Agente" e "Contato" de cada alerta (migration 1031).
 *
 * `agent_inbox_items` guarda só os PONTEIROS (`agent_id`, `contact_id`); o nome vem daqui, por join
 * filtrado pela organização da sessão. Contato anonimizado (LGPD) já tem o nome trocado na própria
 * tabela `contacts`, então nada de nome fica gravado no alerta. Acessório: se a leitura falhar, os
 * alertas seguem sem nome (null), nunca derrubam a rota.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { logger } from "@/lib/logger";

export interface AlvoDoAlerta {
  agent_id: string | null;
  contact_id: string | null;
  agent_name: string | null;
  contact_name: string | null;
}

type ComPonteiros = { agent_id?: string | null; contact_id?: string | null };

export async function anexarAgenteEContato<T extends ComPonteiros>(
  admin: Pick<SupabaseClient, "from">,
  organizationId: string,
  itens: T[],
): Promise<Array<T & AlvoDoAlerta>> {
  const agentIds = [...new Set(itens.map((i) => i.agent_id).filter((v): v is string => !!v))];
  const contactIds = [...new Set(itens.map((i) => i.contact_id).filter((v): v is string => !!v))];
  const nomeDoAgente = new Map<string, string>();
  const nomesDosContatos = new Map<string, string>();
  try {
    if (agentIds.length > 0) {
      const { data, error } = await admin
        .from("ai_agents")
        .select("id, name")
        .eq("organization_id", organizationId)
        .in("id", agentIds);
      if (error) throw new Error(error.message);
      for (const a of (data ?? []) as Array<{ id: string; name: string | null }>) {
        if (a.name) nomeDoAgente.set(a.id, a.name);
      }
    }
    if (contactIds.length > 0) {
      const { data, error } = await admin
        .from("contacts")
        .select("id, name, display_name")
        .eq("organization_id", organizationId)
        .in("id", contactIds);
      if (error) throw new Error(error.message);
      for (const c of (data ?? []) as Array<{ id: string; name: string | null; display_name: string | null }>) {
        const nome = nomeDoContato(c);
        if (nome) nomesDosContatos.set(c.id, nome);
      }
    }
  } catch (err) {
    logger.warn("[ai-inbox] nomes de agente/contato indisponíveis", {
      error: err instanceof Error ? err.message.slice(0, 200) : String(err),
    });
  }
  return itens.map((i) => ({
    ...i,
    agent_id: i.agent_id ?? null,
    contact_id: i.contact_id ?? null,
    agent_name: i.agent_id ? (nomeDoAgente.get(i.agent_id) ?? null) : null,
    contact_name: i.contact_id ? (nomesDosContatos.get(i.contact_id) ?? null) : null,
  }));
}
