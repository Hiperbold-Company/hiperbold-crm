import { precoParaCentavos, type Produto } from "@/lib/schemas/produtos";

const MOEDA_VALIDA = /^[A-Z]{3}$/;

export function formatarPrecoProduto(
  precoCents: number | null | undefined,
  moeda: string | null | undefined,
  locale: string,
): string {
  // Preço "sob consulta" (sem valor fixo): não há número a formatar.
  if (precoCents == null) return "—";
  const codigo = moeda && MOEDA_VALIDA.test(moeda.toUpperCase()) ? moeda.toUpperCase() : "BRL";
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: codigo,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(precoCents / 100);
}

/** `catalog_products.origem` de quem veio do catálogo do WhatsApp Business da loja. */
export const ORIGEM_WHATSAPP = "whatsapp";

/** O corte da descrição nas demais origens. A do WhatsApp vai inteira. */
const TETO_DA_DESCRICAO = 280;

/** O teto de um texto no envio (`sendMessageSchema`). */
export const TETO_DO_TEXTO = 4096;

/** Corta com "...", sem deixar metade de um emoji no fim. */
const cortarTexto = (texto: string, teto: number) =>
  texto.length > teto ? `${texto.slice(0, teto - 3).replace(/[\uD800-\uDBFF]$/, "")}...` : texto;

/**
 * A descrição já diz o preço, com o símbolo ou o código da moeda ("R$ 78.900,00", "R$78.900")?
 * O símbolo é exigido: "78.900" sozinho pode ser a quilometragem.
 */
export function descricaoJaTrazOPreco(
  descricao: string,
  precoCents: number,
  moeda: string,
  locale: string,
): boolean {
  const codigo = MOEDA_VALIDA.test(moeda.toUpperCase()) ? moeda.toUpperCase() : "BRL";
  const marcas = new Set([codigo]);
  for (const currencyDisplay of ["symbol", "narrowSymbol"] as const) {
    const partes = new Intl.NumberFormat(locale, { style: "currency", currency: codigo, currencyDisplay })
      .formatToParts(0);
    for (const p of partes) if (p.type === "currency") marcas.add(p.value.trim());
  }
  const alternativas = [...marcas]
    .sort((a, b) => b.length - a.length)
    .map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  // Sem letra nem cifrão antes do símbolo: o "$" de "R$" ou "US$" não vale por outra moeda.
  const valores = descricao.matchAll(new RegExp(`(?<![\\p{L}$])(?:${alternativas})\\s*(\\d[\\d.,]*)`, "gu"));
  for (const v of valores) {
    if (precoParaCentavos(v[1]!.replace(/[.,]+$/, "")) === precoCents) return true;
  }
  return false;
}

type ProdutoDaMensagem = Pick<
  Produto,
  "nome" | "codigo" | "descricao" | "preco_cents" | "moeda"
> & { origem?: string | null };

/**
 * O texto do produto para o cliente. A prévia da tela e o servidor que envia
 * (`POST /api/v1/conversations/[id]/produtos`) usam ESTA função.
 *
 * Produto do catálogo do WhatsApp: o código é o número interno do WhatsApp, que não diz nada ao
 * cliente, então não aparece; e a descrição é a que a loja escreveu, inteira e com as quebras de linha.
 * O texto todo respeita `TETO_DO_TEXTO`.
 */
export function montarMensagemDoProduto(
  produto: ProdutoDaMensagem,
  quantidade: number,
  locale: string,
  t: (texto: string) => string = (texto) => texto,
): string {
  const doWhatsApp = produto.origem === ORIGEM_WHATSAPP;
  const qtd = Math.max(1, Math.floor(quantidade));
  const unitario = formatarPrecoProduto(produto.preco_cents, produto.moeda, locale);
  const descricao = produto.descricao?.trim() ?? "";
  const linhas = [
    produto.codigo && !doWhatsApp ? `*${produto.nome}* (${produto.codigo})` : `*${produto.nome}*`,
  ];

  if (qtd === 1 || produto.preco_cents == null) {
    const repetiria =
      doWhatsApp &&
      (produto.preco_cents == null ||
        descricaoJaTrazOPreco(descricao, produto.preco_cents, produto.moeda, locale));
    if (!repetiria) linhas.push(`${t("Preço")}: ${unitario}`);
  } else {
    const total = formatarPrecoProduto(produto.preco_cents * qtd, produto.moeda, locale);
    linhas.push(`${t("Quantidade")}: ${qtd} · ${t("Unitário")}: ${unitario}`);
    linhas.push(`${t("Total")}: ${total}`);
  }

  if (descricao) {
    linhas.push("", doWhatsApp ? descricao : cortarTexto(descricao, TETO_DA_DESCRICAO));
  }

  return cortarTexto(linhas.join("\n"), TETO_DO_TEXTO);
}

export function calcularNovoValorNegocio(
  valorAtualCents: number | null | undefined,
  precoUnitarioCents: number,
  quantidade: number,
  modo: "somar" | "substituir",
): number {
  const qtd = Math.max(1, Math.floor(quantidade));
  const acrescimo = Math.max(0, Math.round(precoUnitarioCents)) * qtd;
  if (modo === "substituir") return acrescimo;
  const base = Math.max(0, Math.round(valorAtualCents ?? 0));
  return base + acrescimo;
}
