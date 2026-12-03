/**
 * A CAPTURA de um lote do histórico do app WhatsApp Business (coexistência, D-172).
 *
 * A Meta manda capturar primeiro e processar depois, e a sincronização só pode ser pedida UMA vez:
 * lote perdido não volta. Por isso a rota do webhook só grava o `value` cru em
 * `meta_historico_lotes` e devolve 2xx; quem lê é a rodada do cron `meta-history-import`.
 *
 * Organização e sessão vêm de quem chama, resolvidas pelo TOKEN do caminho — nunca do corpo.
 * Falha ao gravar é o único caso em que o webhook responde 5xx: aqui perder é pior que repetir
 * (a reentrega do mesmo lote é absorvida pela deduplicação por `external_id` na rodada).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { HistoryChunkEvent } from "./webhook";

export type ResultadoDaCaptura = { ok: true } | { ok: false; motivo: string };

export async function capturarLoteDoHistorico(
  admin: SupabaseClient,
  dono: { organizationId: string; channelSessionId: string },
  e: HistoryChunkEvent,
): Promise<ResultadoDaCaptura> {
  const { error } = await admin.from("meta_historico_lotes").insert({
    organization_id: dono.organizationId,
    channel_session_id: dono.channelSessionId,
    phone_number_id: e.phoneNumberId || null,
    payload: e.value,
  } as never);
  if (error) return { ok: false, motivo: `captura_do_historico: ${error.code ?? error.message ?? "erro"}` };
  return { ok: true };
}
