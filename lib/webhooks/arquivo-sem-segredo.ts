/**
 * Cabeçalhos que vão para o arquivo de webhook (`webhook_events_log`) sem servir de reenvio (D-249 item 5).
 *
 * O arquivo é legível por gerente+ pela REST. Com o corpo e a assinatura lado a lado, quem lê o arquivo
 * reapresenta a entrega e ela passa na conferência do HMAC (a Nuvemshop e a Meta assinam só o corpo, sem
 * carimbo de tempo). Por isso, para as fontes que não são o WAHA (que tem a própria limpeza, 1080):
 *
 *   - credencial sai inteira: `authorization*`, `cookie`, `x-api-key`, `asaas-access-token` (token estático
 *     do Asaas) e `x-turnstile-token`;
 *   - cabeçalho de assinatura (nome com `signature` ou `hmac`) fica com o VALOR trocado pelo hash
 *     `sha256:<hex>`, o mesmo formato de `hashDaAssinatura`: ainda dá para saber que havia assinatura,
 *     comparar duas entregas e reconferir (hash do HMAC esperado contra o guardado), e não dá para
 *     reapresentá-la.
 *
 * A migration 1083 aplica a mesma regra às linhas antigas, no mesmo formato.
 */
import { hashDaAssinatura } from "@/lib/waha/arquivo-sem-reenvio";

export { hashDaAssinatura };

const CREDENCIAIS = new Set(["cookie", "x-api-key", "asaas-access-token", "x-turnstile-token"]);

/** Nome de cabeçalho de assinatura (comparação em minúsculas). */
export function ehCabecalhoDeAssinatura(nome: string): boolean {
  const c = nome.toLowerCase();
  return c.includes("signature") || c.includes("hmac");
}

export function cabecalhosSemSegredo(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((valor, chave) => {
    const c = chave.toLowerCase();
    if (c.startsWith("authorization") || CREDENCIAIS.has(c)) return;
    if (ehCabecalhoDeAssinatura(c)) {
      out[c] = valor.startsWith("sha256:") ? valor : (hashDaAssinatura(valor) ?? "");
      return;
    }
    out[c] = valor;
  });
  return out;
}
