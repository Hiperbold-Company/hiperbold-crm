/**
 * UM ENVIO QUE LANÇOU ERRO SAIU OU NÃO SAIU?
 *
 * Só há certeza de que NÃO saiu quando o provedor recusou o pedido (4xx) ou
 * quando paramos antes da rede (sem credencial, modelo que não serve, tipo não
 * suportado). Conexão cortada, 408, 5xx e erro que ninguém conhece são
 * AMBÍGUOS: o provedor pode ter aceitado antes de falhar.
 *
 * Os adapters lançam texto (`<canal>_<código>: …`, `<canal>_send_failed: <status> …`).
 * No oficial o código é o da Graph e o status HTTP se perde; por isso os
 * códigos que a plataforma documenta como falha DELA (5xx) são listados aqui.
 */

/** Códigos da Graph com status 5xx: erro desconhecido, serviço fora do ar, manutenção. */
const FALHA_DA_PLATAFORMA: ReadonlySet<number> = new Set([1, 2, 131000, 131016, 131057, 133004]);

/** Recusas nossas, antes de qualquer chamada de envio. */
const ANTES_DA_REDE =
  /^(?:template_[a-z_]+|recipient_unavailable|[a-z]+_(?:[a-z]+_)?not_(?:configured|supported)|[a-z]+_erro)(?=:|$)/;

const COM_CODIGO = /^[a-z]+(?:_(?:send|template)_failed:\s*|_)(\d{1,6})\b/;

/** `true` = certeza de que não saiu. `false` = pode ter saído: não repita nem devolva a vaga. */
export function envioFoiRecusado(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : "";
  if (ANTES_DA_REDE.test(msg)) return true;
  const codigo = Number(COM_CODIGO.exec(msg)?.[1] ?? NaN);
  if (Number.isNaN(codigo)) return false;
  return codigo !== 408 && !(codigo >= 500 && codigo <= 599) && !FALHA_DA_PLATAFORMA.has(codigo);
}
