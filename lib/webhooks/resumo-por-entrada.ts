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
 * UMA consulta (paginada só para passar do teto de linhas do PostgREST) para todas as
 * entradas — sem N+1 —, filtrada por `organization_id` da sessão.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { MOTIVO_DA_RECUSA_LABEL, type MotivoDaRecusa } from "@/lib/webhooks/captacao";

export const JANELA_DO_RESUMO_EM_DIAS = 30;

/** Frase para o motivo que o produto ainda não nomeou (vocabulário aberto de `reject_reason`). */
export const FRASE_DE_ERRO_GENERICA =
  "A última chamada foi recusada por um motivo que o CRM não identificou.";

const PAGINA = 1000;
const MAXIMO_DE_PAGINAS = 10;
const DIA_EM_MS = 24 * 60 * 60 * 1000;

export interface ResumoDaEntrada {
  /** Chamadas recebidas nos últimos 30 dias (qualquer desfecho). */
  calls_30d: number;
  /** A última chamada, se foi recusada; senão `null`. */
  last_error: { message: string; at: string } | null;
}

export interface CapturaResumida {
  webhook_source_id: string | null;
  outcome: string;
  reject_reason: string | null;
  received_at: string;
}

export function fraseDoErro(motivo: string | null, t: (texto: string) => string): string {
  const conhecida = motivo !== null && Object.hasOwn(MOTIVO_DA_RECUSA_LABEL, motivo);
  return t(conhecida ? MOTIVO_DA_RECUSA_LABEL[motivo as MotivoDaRecusa] : FRASE_DE_ERRO_GENERICA);
}

/** Pura: agrega capturas (qualquer ordem) por entrada. Ignora o que está fora da janela. */
export function resumirCapturas(
  capturas: CapturaResumida[],
  ids: string[],
  agora: Date,
  t: (texto: string) => string,
): Map<string, ResumoDaEntrada> {
  const limite = agora.getTime() - JANELA_DO_RESUMO_EM_DIAS * DIA_EM_MS;
  const resumo = new Map<string, ResumoDaEntrada>(
    ids.map((id) => [id, { calls_30d: 0, last_error: null }]),
  );
  const maisRecente = new Map<string, CapturaResumida>();
  for (const c of capturas) {
    if (!c.webhook_source_id) continue;
    const r = resumo.get(c.webhook_source_id);
    const quando = new Date(c.received_at).getTime();
    if (!r || Number.isNaN(quando) || quando < limite) continue;
    r.calls_30d += 1;
    const atual = maisRecente.get(c.webhook_source_id);
    if (!atual || quando > new Date(atual.received_at).getTime()) {
      maisRecente.set(c.webhook_source_id, c);
    }
  }
  for (const [id, c] of maisRecente) {
    if (c.outcome === "recusado") {
      const r = resumo.get(id);
      if (r) r.last_error = { message: fraseDoErro(c.reject_reason, t), at: c.received_at };
    }
  }
  return resumo;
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
  const linhas: CapturaResumida[] = [];
  for (let p = 0; p < MAXIMO_DE_PAGINAS; p++) {
    const { data, error } = await opts.supabase
      .from("webhook_lead_captures")
      .select("webhook_source_id, outcome, reject_reason, received_at")
      .eq("organization_id", opts.organizationId)
      .in("webhook_source_id", opts.ids)
      .gte("received_at", desde)
      .order("received_at", { ascending: false })
      .order("id", { ascending: false })
      .range(p * PAGINA, (p + 1) * PAGINA - 1);
    if (error) throw new Error(error.message);
    const pagina = (data ?? []) as unknown as CapturaResumida[];
    linhas.push(...pagina);
    if (pagina.length < PAGINA) break;
  }
  return resumirCapturas(linhas, opts.ids, agora, opts.t);
}
