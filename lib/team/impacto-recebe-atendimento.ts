/** O que a tela precisa dizer ANTES de alguém deixar de receber atendimento (migration 1322). Só leitura. */
import type { SupabaseClient } from "@supabase/supabase-js";

import { nomeDoCanal } from "@/lib/channels/estado";
import { loadChannelRoutingSettings, type ChannelRoutingSettings } from "@/lib/routing/channel-policies";
import { OPEN_LOAD_STATUSES } from "@/lib/routing/eligibility";

export interface ImpactoDeDesligar {
  conversas_abertas: number;
  negocios_abertos: number;
  /** Ninguém mais da equipe recebe atendimento. */
  ultima_pessoa: boolean;
  /** Números que, sem esta pessoa, ficam sem ninguém que receba. */
  canais_sem_ninguem: string[];
  /** Números cujo destino padrão é esta pessoa. */
  canais_de_destino: string[];
  /** Tipos de agendamento ativos que ela atende. */
  tipos_de_agenda: string[];
}

/** Os números cujos responsáveis escolhidos não teriam mais ninguém que receba, sem `userId`. */
export function canaisSemNinguem(config: ChannelRoutingSettings, userId: string): string[] {
  const recebem = new Set(config.members.filter((m) => m.recebe_atendimento && m.id !== userId).map((m) => m.id));
  return config.channels
    .filter((c) => c.user_ids.includes(userId) && !c.user_ids.some((id) => recebem.has(id)))
    .map((c) => nomeDoCanal(c));
}

/** `null` = a pessoa não é membro ativo desta organização. `admin` é service role; `org` vem da sessão. */
export async function impactoDeDesligar(
  admin: SupabaseClient,
  org: string,
  userId: string,
): Promise<ImpactoDeDesligar | null> {
  const { data: membro, error } = await admin
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", org)
    .eq("user_id", userId)
    .is("revoked_at", null)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!membro) return null;

  const [conversas, negocios, tipos, profissional, config] = await Promise.all([
    admin
      .from("conversations")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", org)
      .eq("assigned_to_user_id", userId)
      .in("status", [...OPEN_LOAD_STATUSES]),
    admin
      .from("crm_leads")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", org)
      .eq("owner_user_id", userId)
      .eq("status", "open"),
    admin
      .from("calendar_event_types")
      .select("id, name, service_enabled, default_owner_user_id")
      .eq("organization_id", org)
      .eq("is_active", true)
      .order("name"),
    admin
      .from("calendar_service_professionals")
      .select("event_type_id")
      .eq("organization_id", org)
      .eq("user_id", userId),
    loadChannelRoutingSettings(admin, org),
  ]);
  if (conversas.error) throw new Error(conversas.error.message);
  if (negocios.error) throw new Error(negocios.error.message);
  if (tipos.error) throw new Error(tipos.error.message);
  if (profissional.error) throw new Error(profissional.error.message);
  const servicosDela = new Set((profissional.data ?? []).map((s) => s.event_type_id));

  return {
    conversas_abertas: conversas.count ?? 0,
    negocios_abertos: negocios.count ?? 0,
    ultima_pessoa: !config.members.some((m) => m.recebe_atendimento && m.id !== userId),
    canais_sem_ninguem: canaisSemNinguem(config, userId),
    canais_de_destino: config.channels.filter((c) => c.default_assignee_user_id === userId).map((c) => nomeDoCanal(c)),
    tipos_de_agenda: (tipos.data ?? [])
      .filter((x) => (x.service_enabled ? servicosDela.has(x.id) : x.default_owner_user_id === userId))
      .map((x) => String(x.name)),
  };
}
