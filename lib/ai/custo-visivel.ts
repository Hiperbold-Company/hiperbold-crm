/**
 * DÓLAR SÓ PARA O DONO DA PLATAFORMA (decisão do dono, 09/12/2026; auditoria M1/P3).
 *
 * O cliente é cobrado em TOKENS (3 milhões por mês, `lib/billing/tokens/franquia.ts`) e nunca vê
 * dólar nem o teto em dólar — nem quem usa a chave própria (BYOK): toda tela e toda resposta de
 * `/api/v1` da organização sai sem custo e sem preço de modelo. Só o administrador da plataforma,
 * fora de sessão de suporte, recebe esses campos. As colunas de custo também saíram do SELECT de
 * `authenticated` no banco (migration 1250): quem precisa do custo lê pelo service role.
 */

interface QuemPergunta {
  is_platform_admin?: boolean | null;
  support?: unknown;
}

/** Só o administrador da plataforma, fora de sessão de suporte, vê dólar. */
export function podeVerCusto(user: QuemPergunta | null | undefined): boolean {
  return user?.is_platform_admin === true && !user.support;
}

type ComPreco = {
  input_price_per_million_cents?: unknown;
  output_price_per_million_cents?: unknown;
};

/** O modelo do catálogo sem o preço por milhão (para quem não pode ver dólar). */
export function semPrecoDoModelo<T extends ComPreco>(
  m: T,
): Omit<T, "input_price_per_million_cents" | "output_price_per_million_cents"> {
  const { input_price_per_million_cents: _e, output_price_per_million_cents: _s, ...resto } = m;
  void _e;
  void _s;
  return resto;
}
