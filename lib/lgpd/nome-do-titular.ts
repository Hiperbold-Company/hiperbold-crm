/**
 * Como o titular de um pedido LGPD se chama na lista.
 *
 * Titular anonimizado mostra SÓ o rótulo anonimizado (`display_name`); o `name`
 * antigo nunca sai, mesmo se alguma linha o tiver deixado para trás. Sem nome
 * apresentável devolve `null` e a tela cai no identificador de sempre.
 */
export interface TitularLido {
  name?: string | null;
  display_name?: string | null;
  is_anonymized?: boolean | null;
}

export function nomeDoTitular(c: TitularLido): string | null {
  const limpo = (v?: string | null) => (v && v.trim() !== "" ? v.trim() : null);
  if (c.is_anonymized) return limpo(c.display_name);
  return limpo(c.display_name) ?? limpo(c.name);
}
