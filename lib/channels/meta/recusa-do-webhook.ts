/**
 * Guarda o corpo cru de uma entrega da Meta que respondeu 200 SEM entrar.
 *
 * O 200 encerra o assunto do lado da Meta: ela não manda de novo. Então esta linha de
 * `webhook_events_log` (`status = 'error'`, com o motivo) é a única cópia do que o cliente
 * escreveu. Só para o que tentar de novo não conserta; falha passageira pede reentrega e não
 * passa por aqui.
 *
 * Quem chama já conferiu a assinatura. Nunca lança: perder o arquivo é ruim, derrubar a
 * resposta faria a Meta reentregar o corpo que acabamos de recusar.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { abrirArquivoDoWebhook, fecharArquivoDoWebhook } from "../arquivo-de-webhook";
import { CHANNEL_PROVIDER_META } from "../capabilities";
import { ehLoteDoHistorico } from "./historico-captura";
import type { MetaWebhookSession } from "./session";

export async function arquivarEntregaDaMeta(
  admin: SupabaseClient,
  entrega: { sessao: MetaWebhookSession; token: string; rawBody: string; headers: Headers },
  motivo: string,
): Promise<void> {
  // O lote do histórico do app é conversa crua de meses e já tem a tabela dele, que poda
  // (mesma regra de `_entrada-do-canal.ts`).
  const omitirCorpo = ehLoteDoHistorico(entrega.rawBody);
  const id = await abrirArquivoDoWebhook(admin, {
    organizationId: entrega.sessao.organizationId,
    channelSessionId: entrega.sessao.id,
    provider: CHANNEL_PROVIDER_META,
    rawBody: omitirCorpo ? "" : entrega.rawBody,
    ...(omitirCorpo
      ? { corpoOmitido: { motivo: "lote do histórico do app", bytes: Buffer.byteLength(entrega.rawBody, "utf8") } }
      : {}),
    headers: entrega.headers,
    segredos: [entrega.token],
  });
  await fecharArquivoDoWebhook(admin, id, {
    status: "error",
    validSignature: true,
    erro: motivo.slice(0, 500),
  });
}
