/**
 * Cabeçalhos que vão para o arquivo de webhook (`webhook_events_log`) sem servir de reenvio (D-249 item 5).
 *
 * O arquivo é legível por gerente+ pela REST. Com o corpo e a assinatura lado a lado, quem lê o arquivo
 * reapresenta a entrega e ela passa na conferência do HMAC (a Nuvemshop e a Meta assinam só o corpo, sem
 * carimbo de tempo). Por isso, para as fontes que não são o canal de WhatsApp por servidor próprio (que tem a própria limpeza, 1080):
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
import { createHash } from "node:crypto";

/** `sha256:<hex>` da assinatura recebida, ou `null` sem assinatura. */
export function hashDaAssinatura(assinatura: string | null | undefined): string | null {
  if (!assinatura) return null;
  return `sha256:${createHash("sha256").update(assinatura, "utf8").digest("hex")}`;
}

/**
 * Cabeçalhos que saem inteiros do arquivo. Além das credenciais, os que o proxy ou a borda acrescentam com o
 * CAMINHO da requisição (`x-pathname`, gravado em `proxy.ts` em toda requisição): o caminho de um webhook por
 * token carrega o token (`/api/v1/webhooks/<canal>/<token>`), e o arquivo é legível por gerente+.
 * A migration 1083 aplica a mesma lista às linhas antigas (`MESMA LISTA`: manter as duas iguais).
 */
export const CABECALHOS_FORA_DO_ARQUIVO: readonly string[] = [
  "cookie",
  "x-api-key",
  "asaas-access-token",
  "x-turnstile-token",
  "x-pathname",
  "x-forwarded-uri",
  "x-original-uri",
  "x-original-url",
  "x-rewrite-url",
  "x-invoke-path",
  "x-matched-path",
  "proxy-authorization",
  "x-webhook-token",
  "x-auth-token",
  "apikey",
  "x-access-token",
];

const CREDENCIAIS = new Set(CABECALHOS_FORA_DO_ARQUIVO);

/** Menor segredo que vale procurar no VALOR de um cabeçalho (abaixo disso o falso positivo pesa mais). */
const TAMANHO_MINIMO_DO_SEGREDO = 8;

/** Nome de cabeçalho de assinatura (comparação em minúsculas). */
export function ehCabecalhoDeAssinatura(nome: string): boolean {
  const c = nome.toLowerCase();
  return c.includes("signature") || c.includes("hmac");
}

/**
 * `segredos`: valores que não podem aparecer em cabeçalho nenhum (ex.: o token do caminho). Cabeçalho cujo
 * valor CONTÉM um deles (não vazio, com ao menos 8 caracteres) sai. A assinatura recebe sempre o hash, mesmo
 * quando o valor do remetente já começa com `sha256:` (o atalho só cabe na migration, que relê o que o
 * próprio arquivo gravou).
 */
export function cabecalhosSemSegredo(
  headers: Headers,
  opcoes: { segredos?: ReadonlyArray<string | null | undefined> } = {},
): Record<string, string> {
  const segredos = (opcoes.segredos ?? []).filter(
    (x): x is string => typeof x === "string" && x.length >= TAMANHO_MINIMO_DO_SEGREDO,
  );
  const out: Record<string, string> = {};
  headers.forEach((valor, chave) => {
    const c = chave.toLowerCase();
    if (c.startsWith("authorization") || CREDENCIAIS.has(c)) return;
    if (segredos.some((x) => valor.includes(x))) return;
    if (ehCabecalhoDeAssinatura(c)) {
      out[c] = hashDaAssinatura(valor) ?? "";
      return;
    }
    out[c] = valor;
  });
  return out;
}
