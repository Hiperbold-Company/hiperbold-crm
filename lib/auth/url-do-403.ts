/**
 * Monta e valida o `?de=` da tela /403: a tela que o usuário tentou abrir.
 * Módulo puro (sem `next/*`): é a mesma regra no redirecionamento, na página
 * e no botão "Pedir acesso". O servidor da rota de pedido revalida por conta própria.
 */

/** Só caminho interno do app: começa por /app ou /admin, sem `//`, `\`, query nem hash. */
export function caminhoDeOrigemValido(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  const v = valor.trim();
  if (!v || v.length > 200) return null;
  if (v.includes("//") || v.includes("\\") || /[?#\s]/.test(v)) return null;
  if (!/^\/(app|admin)(\/|$)/.test(v)) return null;
  return v;
}

/** URL do /403 com a origem; caminho inválido ou ausente devolve `/403` simples. */
export function urlDo403(caminho?: string | null): string {
  const limpo = caminhoDeOrigemValido((caminho ?? "").split(/[?#]/)[0]);
  return limpo ? `/403?de=${encodeURIComponent(limpo)}` : "/403";
}
