/**
 * A FRANQUIA DE TOKENS COBRE O CUSTO REAL (decisão do dono, 09/12/2026).
 *
 * Cada chamada pela chave da instalação desconta da carteira o MAIOR entre:
 *  (a) os tokens ponderados de sempre (`fn_billing_tokens_ponderados`, inalterada), e
 *  (b) o custo real da chamada convertido a `TOKENS_DA_FRANQUIA_POR_USD` tokens por dólar:
 *      ceil(custo_usd × 1.000.000) = ceil(cost_cents × 10.000).
 *
 * Consequência: N tokens de franquia nunca custam mais que N / 1.000.000 dólares (3 milhões, no
 * máximo US$ 3). No Luna vale (a), porque ele custa menos que US$ 1 por milhão de tokens ponderados;
 * num modelo caro vale (b). O cliente vê só tokens: dólar e teto em dólar nunca vão para a tela.
 *
 * O débito é feito NO BANCO (`fn_billing_debitar_chamada`, gatilho de `llm_calls`, sob a trava
 * por organização) pela função `fn_billing_debito_da_chamada` (migration 1245). Este arquivo é o
 * espelho em TypeScript da mesma regra, para teste e para quem precisar estimar; a constante tem
 * paridade com `fn_billing_tokens_da_franquia_por_usd()` em `tests/unit/franquia-cobre-o-custo.test.ts`.
 *
 * O peso por propósito (`billing_settings.pesos_por_proposito`, 0..100) multiplica só os tokens
 * ponderados (a). A parte do custo (b) conta sempre inteira (migration 1251): com peso, a garantia
 * acima deixava de valer, e o embedding (peso 0) saía de graça mesmo custando.
 */

/** Quantos tokens da franquia valem US$ 1 de custo real. */
export const TOKENS_DA_FRANQUIA_POR_USD = 1_000_000;

/** (b): o custo da chamada em tokens da franquia, sem peso nenhum. Custo nulo ou não positivo = 0. */
export function tokensDoCusto(costCents: number | null | undefined): number {
  if (costCents === null || costCents === undefined || !Number.isFinite(costCents) || costCents <= 0) return 0;
  // Centavos -> dólar -> tokens; inteiro para cima, como no banco.
  return Math.ceil((costCents * TOKENS_DA_FRANQUIA_POR_USD) / 100 - 1e-9);
}

/**
 * O débito de uma chamada: o maior entre os tokens ponderados (o peso por propósito já aplicado
 * neles) e o custo em tokens, que conta inteiro.
 */
export function debitoDaChamada(d: { tokensPonderados: number; costCents: number | null | undefined }): number {
  return Math.max(d.tokensPonderados, tokensDoCusto(d.costCents));
}
