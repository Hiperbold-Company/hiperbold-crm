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
import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { HistoryChunkEvent } from "./webhook";

export type ResultadoDaCaptura = { ok: true; repetido: boolean } | { ok: false; motivo: string };

/**
 * O corpo cru traz um change `field: "history"`? Quem arquiva o corpo do webhook usa isto para
 * NÃO guardar uma segunda cópia da conversa crua. Barato: só faz o parse quando a palavra aparece.
 */
export function ehLoteDoHistorico(rawBody: string): boolean {
  if (!rawBody.includes('"history"')) return false;
  try {
    const corpo = JSON.parse(rawBody) as { entry?: Array<{ changes?: Array<{ field?: unknown }> }> };
    return (corpo.entry ?? []).some((e) => (e?.changes ?? []).some((c) => c?.field === "history"));
  } catch {
    return false;
  }
}

/**
 * Hash do `value` do lote: a reentrega da Meta traz o MESMO lote, e o único
 * `(organization_id, payload_sha256)` faz o segundo insert virar "já capturado" (2xx, sem linha
 * nova). O hash fica depois que o payload é esvaziado, então a reentrega tardia também é barrada.
 */
export function hashDoLote(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value ?? null), "utf8").digest("hex");
}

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
    payload_sha256: hashDoLote(e.value),
  } as never);
  if (error) {
    if (error.code === "23505") return { ok: true, repetido: true };
    return { ok: false, motivo: `captura_do_historico: ${error.code ?? error.message ?? "erro"}` };
  }
  return { ok: true, repetido: false };
}
