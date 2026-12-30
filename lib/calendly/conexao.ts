/**
 * O que a rota de conexão precisa, fora da rota: conferir que o que a tela
 * escolheu é da MESMA empresa, e importar as reuniões futuras.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import { reunioesFuturas, type Buscar } from "./cliente";
import type { ConfiguracaoDoCalendly } from "./configuracao";
import { processarAvisoDoCalendly } from "./processar";
import { PESSOA_NAO_RECEBE } from "@/lib/team/recebe-atendimento";

type SB = SupabaseClient;

export interface EscolhasDaTela {
  event_type_id: string;
  owner_user_id: string;
  etapa_ao_agendar_id?: string | null;
  etapa_ao_cancelar_id?: string | null;
}

export type ConferenciaDasEscolhas = { ok: true } | { ok: false; campo: keyof EscolhasDaTela; mensagem: string };

/** Tudo é conferido contra a organização da sessão: nenhum id do corpo vale sem ser da casa. */
export async function conferirEscolhas(
  db: SB,
  org: string,
  e: EscolhasDaTela,
  /** O responsável já gravado: mantê-lo ao ajustar outra coisa não é escolher (migration 1322). */
  responsavelAtual: string | null = null,
): Promise<ConferenciaDasEscolhas> {
  const { data: tipo } = await db
    .from("calendar_event_types")
    .select("id, is_active, service_enabled")
    .eq("organization_id", org)
    .eq("id", e.event_type_id)
    .maybeSingle();
  const t = tipo as { is_active: boolean; service_enabled: boolean | null } | null;
  if (!t || !t.is_active) return { ok: false, campo: "event_type_id", mensagem: "Escolha um tipo de reunião ativo da Agenda." };
  if (t.service_enabled) {
    return { ok: false, campo: "event_type_id", mensagem: "Escolha um tipo de reunião que não seja um serviço com vagas." };
  }
  const { data: membro } = await db
    .from("user_organizations")
    .select("user_id, recebe_atendimento")
    .eq("organization_id", org)
    .eq("user_id", e.owner_user_id)
    .is("revoked_at", null)
    .maybeSingle();
  if (!membro) return { ok: false, campo: "owner_user_id", mensagem: "Escolha um responsável que faça parte da equipe." };
  if ((membro as { recebe_atendimento?: boolean }).recebe_atendimento === false && e.owner_user_id !== responsavelAtual) {
    return { ok: false, campo: "owner_user_id", mensagem: PESSOA_NAO_RECEBE };
  }
  for (const campo of ["etapa_ao_agendar_id", "etapa_ao_cancelar_id"] as const) {
    const id = e[campo];
    if (!id) continue;
    const { data: etapa } = await db
      .from("crm_stages")
      .select("id")
      .eq("organization_id", org)
      .eq("id", id)
      .eq("is_archived", false)
      .maybeSingle();
    if (!etapa) return { ok: false, campo, mensagem: "Escolha uma etapa de um funil desta empresa." };
  }
  return { ok: true };
}

/**
 * Traz as reuniões futuras ativas da conta conectada, pelo MESMO `processar` do
 * webhook, SEM gatilho de automação (50 reuniões de uma vez não podem virar 50
 * mensagens). Nunca lança: a conexão já está feita, e a importação é extra.
 */
export async function importarReunioesFuturas(
  db: SB,
  input: { organizationId: string; token: string; config: ConfiguracaoDoCalendly; requestId: string; buscar?: Buscar },
): Promise<{ importadas: number; falhas: number }> {
  let importadas = 0;
  let falhas = 0;
  try {
    const convidados = await reunioesFuturas(input.token, input.config.calendly_user_uri, new Date(), input.buscar);
    for (const c of convidados) {
      try {
        const r = await processarAvisoDoCalendly(
          db,
          { organizationId: input.organizationId, config: input.config, requestId: input.requestId, importacao: true },
          "invitee.created",
          c,
        );
        if (r.acao === "criada" || r.acao === "ja_processada" || r.acao === "remarcada") importadas++;
      } catch {
        falhas++;
      }
    }
  } catch (err) {
    logger.warn("[calendly] importação das reuniões futuras falhou", {
      organization_id: input.organizationId,
      error: err instanceof Error ? err.message : String(err),
    });
    falhas++;
  }
  return { importadas, falhas };
}
