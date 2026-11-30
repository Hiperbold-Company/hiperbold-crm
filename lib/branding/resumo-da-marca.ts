/**
 * O resumo "Item / Valor / Origem" da marca da instalação (`/admin/marca`).
 *
 * Puro: lê o que `resolverMarca` JÁ decidiu (`origens`) e não repete a regra de
 * precedência — uma segunda régua mentiria na tela de diagnóstico. Nunca lança:
 * origem desconhecida cai em "padrão do produto".
 */
import type { MarcaResolvida } from "./resolve";

export type OrigemDaPeca = "banco" | "env" | "padrao";

export interface LinhaDoResumoDaMarca {
  /** Chave do dicionário. */
  item: string;
  /** `null` = peça sem valor próprio (usa o desenho do produto). */
  valor: string | null;
  /** `true` quando `valor` é uma frase do produto (chave do dicionário); `false` é o dado da marca (nome, hex). */
  valorTraduzivel?: boolean;
  origem: OrigemDaPeca;
}

function origemDe(codigo: string | undefined): OrigemDaPeca {
  return codigo === "banco" || codigo === "env" ? codigo : "padrao";
}

export function resumoDaMarca(marca: MarcaResolvida): LinhaDoResumoDaMarca[] {
  const o = marca.origens;
  const linhas: LinhaDoResumoDaMarca[] = [
    { item: "Nome", valor: marca.name || null, origem: origemDe(o.nome) },
    { item: "Logo", valor: marca.logoUrl ? "Imagem própria" : null, valorTraduzivel: true, origem: origemDe(o.logoUrl) },
    {
      item: "Logo do tema escuro",
      valor: marca.logoDarkUrl ? "Imagem própria" : null,
      valorTraduzivel: true,
      origem: marca.logoDarkUrl ? origemDe(o.logoDarkUrl) : "padrao",
    },
    { item: "Cor da marca", valor: marca.cor?.semente ?? null, origem: origemDe(o.cor) },
    {
      item: "Cor no tema escuro",
      valor: marca.cor?.corEscura?.semente ?? null,
      origem: marca.cor?.corEscura ? origemDe(o.corEscura) : "padrao",
    },
  ];
  return linhas;
}
