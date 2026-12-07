/**
 * O que é GENÉRICO da Stripe, sem domínio: serve à cobrança do revendedor
 * (`lib/cobranca/provedores/stripe.ts`, tabelas `cobranca_*`) e aos planos da
 * própria Hiperbold para empresas dos EUA (`lib/billing/stripe/*`, tabelas
 * `billing_*`). Nenhuma tabela, nenhum tipo de domínio entra aqui.
 *
 * Sem SDK: `fetch` + `node:crypto`. A chave só vai no header `Authorization`
 * de quem chama; nada aqui recebe nem devolve chave.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export const STRIPE_API_BASE = "https://api.stripe.com/v1";

/**
 * A versão da API fixada. Sem o header, a Stripe responde na versão da CONTA,
 * que muda no painel, e `current_period_end` (no item desde a basil) ou
 * `invoice.parent` sumiriam sem erro nenhum. A decisão da versão está no
 * cabeçalho de `lib/cobranca/provedores/stripe.ts` (05/10/2026).
 */
export const STRIPE_VERSION = "2026-08-26.dahlia";

/** Janela da assinatura do webhook, nos DOIS sentidos: o relógio da VPS pode estar atrás da Stripe. */
export const TOLERANCIA_DO_WEBHOOK_S = 300;

export type ModoDaChaveStripe = "teste" | "producao";

const PREFIXO_DA_CHAVE = /^(?:sk|rk)_(test|live)_[A-Za-z0-9]{10,}$/;

/** `teste`/`producao` pelo prefixo; `null` = não é chave secreta nem restrita (inclusive `pk_`). */
export function modoDaChaveStripe(chave: string): ModoDaChaveStripe | null {
  const m = PREFIXO_DA_CHAVE.exec(chave);
  if (!m) return null;
  return m[1] === "live" ? "producao" : "teste";
}

/** Corpo `application/x-www-form-urlencoded` no formato aninhado da Stripe (`a[b][0][c]=v`). */
export function emFormulario(dados: Record<string, unknown>): string {
  const params = new URLSearchParams();
  const por = (chave: string, valor: unknown): void => {
    if (valor === undefined || valor === null) return;
    if (Array.isArray(valor)) {
      valor.forEach((item, i) => por(`${chave}[${i}]`, item));
      return;
    }
    if (typeof valor === "object") {
      for (const [k, v] of Object.entries(valor)) por(`${chave}[${k}]`, v);
      return;
    }
    params.append(chave, String(valor));
  };
  for (const [k, v] of Object.entries(dados)) por(k, v);
  return params.toString();
}

/**
 * `Stripe-Signature: t=<unix>,v1=<hex>[,v1=<hex>]` = HMAC-SHA256(segredo,
 * `${t}.${corpoCru}`). Confere CADA `v1` (na rotação do segredo a Stripe assina
 * com o velho e o novo por 24 h); `v0` é ignorado. Fora da janela de
 * `TOLERANCIA_DO_WEBHOOK_S`, falso. Nunca lança.
 */
export function assinaturaStripeValida(
  corpoCru: string,
  cabecalho: string | null,
  segredo: string,
  agora: Date,
): boolean {
  if (!cabecalho || !segredo) return false;
  let t: number | null = null;
  const assinaturas: Buffer[] = [];
  for (const parte of cabecalho.split(",")) {
    const i = parte.indexOf("=");
    if (i <= 0) continue;
    const nome = parte.slice(0, i).trim();
    const valor = parte.slice(i + 1).trim();
    if (nome === "t" && /^\d{1,12}$/.test(valor)) t = Number(valor);
    else if (nome === "v1" && /^[0-9a-f]{64}$/.test(valor)) assinaturas.push(Buffer.from(valor, "hex"));
  }
  if (t === null || assinaturas.length === 0) return false;
  // Falha fechada: com `agora` inválido (NaN) a comparação `>` daria false e pularia a janela.
  if (!(Math.abs(agora.getTime() / 1000 - t) <= TOLERANCIA_DO_WEBHOOK_S)) return false;
  const esperada = createHmac("sha256", segredo).update(`${t}.${corpoCru}`, "utf8").digest();
  // Todas comparadas, sem atalho; o tamanho (32 bytes) já foi garantido pelo regex.
  return assinaturas.map((a) => timingSafeEqual(a, esperada)).includes(true);
}
