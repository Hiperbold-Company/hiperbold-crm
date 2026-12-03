/**
 * O que o arquivo do webhook do WAHA (`webhook_events_log`) NÃO guarda em claro (D-240).
 *
 * O arquivo é legível por gerente+ (policy `webhook_events_log_tenant_read`). Com o corpo, a
 * assinatura e o token do caminho lado a lado, quem lê o arquivo reenviava a entrega para
 * `/api/v1/webhooks/waha/<token>` e ela passava na conferência do HMAC. Por isso:
 *
 *   - a assinatura vai como hash (`sha256:<hex>`): ainda dá para comparar duas entregas e para saber
 *     que havia assinatura, e não dá para reapresentá-la;
 *   - o token do caminho não é gravado (a linha já aponta a conexão por `channel_session_id`);
 *   - os cabeçalhos saem sem a assinatura, sem a chave da API e sem credencial de sessão.
 *
 * O corpo fica: o reprocessamento lê `payload_parsed`, e o corpo do WAHA não traz segredo. A
 * migration 1080 aplica a mesma limpeza às linhas antigas, no MESMO formato do hash.
 */
import { createHash } from "node:crypto";

/** Cabeçalhos que não entram no arquivo (comparação em minúsculas). */
const CABECALHOS_FORA = new Set(["cookie", "x-api-key", "x-webhook-hmac"]);

export function cabecalhosDoArquivo(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((valor, chave) => {
    const c = chave.toLowerCase();
    if (c.startsWith("authorization") || CABECALHOS_FORA.has(c)) return;
    out[c] = valor;
  });
  return out;
}

/** `sha256:<hex>` da assinatura recebida, ou `null` sem assinatura. */
export function hashDaAssinatura(assinatura: string | null | undefined): string | null {
  if (!assinatura) return null;
  return `sha256:${createHash("sha256").update(assinatura, "utf8").digest("hex")}`;
}
