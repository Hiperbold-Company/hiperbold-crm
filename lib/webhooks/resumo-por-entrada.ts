/**
 * Resumo por entrada automática (webhook_sources) para a lista do novo visual:
 * chamadas recebidas nos últimos 30 dias e o último erro.
 *
 * FONTE: `webhook_lead_captures`, o registro durável de cada formulário que chegou
 * (`lib/webhooks/captacao.ts`) — com `webhook_source_id`, `outcome` e `reject_reason`.
 * O arquivo forense `webhook_events_log` NÃO serve: a rota de captação o grava sempre
 * com status `received` e nunca o atualiza (nenhuma chamada recusada vira `error`), e o
 * cron de retenção o poda.
 *
 * REGRA DO ÚLTIMO ERRO: mostra-se só se a chamada MAIS RECENTE da entrada (dentro da
 * janela) foi recusada. Se a mais recente deu certo (criado, duplicado, atualizado,
 * recadastro), não há erro a mostrar — o problema já passou. Sem chamadas na janela:
 * contador 0 e sem erro.
 *
 * UMA chamada à RPC `fn_resumo_webhooks_por_entrada` (migration 1037, agrega no banco, `security
 * invoker`: a RLS de gerente vale) para todas as entradas — sem N+1 e sem teto de linhas —,
 * filtrada por `organization_id` da sessão.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { MOTIVO_DA_RECUSA_LABEL, type MotivoDaRecusa } from "@/lib/webhooks/captacao";

export const JANELA_DO_RESUMO_EM_DIAS = 30;

/** Frase para o motivo que o produto ainda não nomeou (vocabulário aberto de `reject_reason`). */
export const FRASE_DE_ERRO_GENERICA =
  "A última chamada foi recusada por um motivo que o CRM não identificou.";

const DIA_EM_MS = 24 * 60 * 60 * 1000;

export interface ResumoDaEntrada {
  /** Chamadas recebidas nos últimos 30 dias (qualquer desfecho). */
  calls_30d: number;
  /** A última chamada, se foi recusada; senão `null`. */
  last_error: { message: string; at: string } | null;
}

/** Uma linha da RPC `fn_resumo_webhooks_por_entrada` (migration 1037): uma por entrada com chamadas. */
export interface LinhaDoResumo {
  webhook_source_id: string;
  chamadas: number | string;
  ultimo_outcome: string;
  ultimo_motivo: string | null;
  ultimo_em: string;
}

export function fraseDoErro(motivo: string | null, t: (texto: string) => string): string {
  const conhecida = motivo !== null && Object.hasOwn(MOTIVO_DA_RECUSA_LABEL, motivo);
  return t(conhecida ? MOTIVO_DA_RECUSA_LABEL[motivo as MotivoDaRecusa] : FRASE_DE_ERRO_GENERICA);
}

export async function resumoPorEntrada(opts: {
  supabase: SupabaseClient;
  organizationId: string;
  ids: string[];
  t: (texto: string) => string;
  agora?: Date;
}): Promise<Map<string, ResumoDaEntrada>> {
  const agora = opts.agora ?? new Date();
  if (opts.ids.length === 0) return new Map();
  const desde = new Date(agora.getTime() - JANELA_DO_RESUMO_EM_DIAS * DIA_EM_MS).toISOString();
  const { data, error } = await opts.supabase.rpc("fn_resumo_webhooks_por_entrada", {
    p_org: opts.organizationId,
    p_desde: desde,
    p_ids: opts.ids,
  });
  if (error) throw new Error(error.message);
  const resumo = new Map<string, ResumoDaEntrada>(
    opts.ids.map((id) => [id, { calls_30d: 0, last_error: null }]),
  );
  for (const l of (data ?? []) as LinhaDoResumo[]) {
    const r = resumo.get(l.webhook_source_id);
    if (!r) continue;
    r.calls_30d = Number(l.chamadas);
    if (l.ultimo_outcome === "recusado") {
      r.last_error = { message: fraseDoErro(l.ultimo_motivo, opts.t), at: l.ultimo_em };
    }
  }
  return resumo;
}
