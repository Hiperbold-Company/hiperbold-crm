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
import { cabecalhosSemSegredo, hashDaAssinatura } from "@/lib/webhooks/arquivo-sem-segredo";

export { hashDaAssinatura };

/**
 * Cabeçalhos do arquivo do WAHA: a lista comum de `cabecalhosSemSegredo` (credencial, caminho da requisição,
 * valor que contém o token do caminho) e, só aqui, `x-webhook-hmac` inteiro (a assinatura vai em
 * `signature_header`, em hash).
 */
export function cabecalhosDoArquivo(
  headers: Headers,
  opcoes: { segredos?: ReadonlyArray<string | null | undefined> } = {},
): Record<string, string> {
  const out = cabecalhosSemSegredo(headers, opcoes);
  delete out["x-webhook-hmac"];
  return out;
}
