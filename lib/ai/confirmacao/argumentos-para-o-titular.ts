/**
 * Os argumentos de uma ação de ferramenta da IA (Leva 4, 1049) como vão na cópia do titular
 * (export LGPD): sem os ids internos. Negócio, etapa, funil, responsável e qualquer outro UUID
 * são chaves do sistema, não dado da pessoa; o resto (título, valor de campo, texto) fica.
 *
 * Regra por FORMA, não por nome: todo valor que é um UUID sai, em qualquer profundidade. Lista
 * permitida por ferramenta envelheceria a cada ferramenta nova; a forma não envelhece.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function limpar(valor: unknown): unknown {
  if (typeof valor === "string") return UUID.test(valor) ? undefined : valor;
  if (Array.isArray(valor)) {
    return valor.map(limpar).filter((v) => v !== undefined);
  }
  if (valor && typeof valor === "object") {
    const saida: Record<string, unknown> = {};
    for (const [chave, v] of Object.entries(valor as Record<string, unknown>)) {
      const limpo = limpar(v);
      if (limpo !== undefined) saida[chave] = limpo;
    }
    return saida;
  }
  return valor;
}

export function argumentosSemIdentificadores(args: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return (limpar(args ?? {}) as Record<string, unknown>) ?? {};
}
