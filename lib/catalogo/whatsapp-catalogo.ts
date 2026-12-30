import { MAXIMO_DE_FOTOS } from "@/lib/catalogo/fotos";
import { phoneLookupVariants } from "@/lib/channels/phone-variants";

/**
 * O CATÁLOGO DO WHATSAPP vira REGISTROS para `planejarRodada` — puro, sem rede e sem banco.
 *
 * A regra da rodada (o que nasce, muda e sai) é a do feed (`lib/catalogo/feed.ts`); aqui só se
 * traduz o produto do WhatsApp. Três coisas que o formato dele esconde:
 *
 *  - `price` vem em MILÉSIMOS ("78900000" = 78.900,00) e com o nome que o feed leria como reais:
 *    por isso o registro sai com `preco_cents`, nunca com o produto cru.
 *  - A URL da foto é assinada e muda a cada leitura. A identidade é o ID da imagem; a URL desta
 *    leitura vai num mapa à parte, só para o download.
 *  - Oculto, sancionado, reprovado ou em análise o cliente não vê no WhatsApp: fica de fora, como
 *    se não estivesse no catálogo. Já o produto com situação desconhecida, preço ilegível ou em
 *    outra moeda pode estar lá: vira recusado com o motivo, e não é desativado.
 */

export interface ProdutoDoWhatsApp {
  id: string;
  name?: unknown;
  description?: unknown;
  price?: unknown;
  currency?: unknown;
  sale_price?: unknown;
  is_hidden?: unknown;
  is_sanctioned?: unknown;
  status_info?: unknown;
  media?: unknown;
}

export interface CatalogoAdaptado {
  /** Para `planejarRodada({ origem: "whatsapp" })`. */
  registros: { id_externo: string; nome: string; descricao: string; preco_cents: string; fotos: string[] }[];
  recusados: { id_externo: string; motivo: string }[];
  /** Identidade da foto (`whatsapp:<id>`) → a URL assinada desta leitura. */
  urls: Map<string, string>;
  /** Id externo → nome, para a tela falar do produto pelo nome. */
  nomes: Map<string, string>;
}

type Tradutor = (texto: string) => string;

const objeto = (valor: unknown): Record<string, unknown> | null =>
  valor !== null && typeof valor === "object" && !Array.isArray(valor) ? (valor as Record<string, unknown>) : null;

const texto = (valor: unknown): string =>
  typeof valor === "string" ? valor.trim() : typeof valor === "number" ? String(valor) : "";

/** Milésimos da moeda → centavos, em inteiros. Fração de centavo ou texto que não é inteiro: `null`. */
export function milesimosParaCentavos(valor: string): number | null {
  if (!/^\d{1,15}$/.test(valor)) return null;
  const milesimos = Number(valor);
  return milesimos % 10 === 0 ? milesimos / 10 : null;
}

/** A promoção só vale quando é clara: menor que o preço cheio e, se tiver datas, legíveis e em vigor. */
function precoDaPromocao(bruto: unknown, cheio: number, agora: Date): number | null {
  const promocao = objeto(bruto);
  if (!promocao) return null;
  const centavos = milesimosParaCentavos(texto(promocao.price));
  if (centavos === null || centavos <= 0 || centavos >= cheio) return null;
  for (const [ponta, vale] of [
    [promocao.start_date, (t: number) => t <= agora.getTime()],
    [promocao.end_date, (t: number) => t > agora.getTime()],
  ] as const) {
    if (ponta === undefined || ponta === null || ponta === "") continue;
    const instante = Date.parse(texto(ponta));
    if (Number.isNaN(instante) || !vale(instante)) return null;
  }
  return centavos;
}

/** As situações em que o cliente comprovadamente não vê o produto. */
const NAO_APROVADO = new Set(["REJECTED", "PENDING"]);

const situacao = (produto: ProdutoDoWhatsApp): string => texto(objeto(produto.status_info)?.status).toUpperCase();

function foraDoCatalogo(produto: ProdutoDoWhatsApp): boolean {
  return produto.is_hidden === true || produto.is_sanctioned === true || NAO_APROVADO.has(situacao(produto));
}

/** Os dois números são o mesmo? No Brasil, com e sem o nono dígito são. */
export function mesmoNumero(a: string, b: string): boolean {
  const deB = phoneLookupVariants(b);
  return phoneLookupVariants(a).some((variante) => deB.includes(variante));
}

/**
 * As 5 primeiras fotos com o endereço desta leitura. Uma imagem sem id ou sem endereço devolve a
 * lista VAZIA ("o WhatsApp não falou de foto"): gravar só as outras apagaria fotos boas do produto.
 */
function fotosDoProduto(produto: ProdutoDoWhatsApp): Map<string, string> {
  const imagens = objeto(produto.media)?.images;
  const fotos = new Map<string, string>();
  for (const imagem of Array.isArray(imagens) ? imagens : []) {
    if (fotos.size >= MAXIMO_DE_FOTOS) break;
    const id = texto(objeto(imagem)?.id);
    const url = texto(objeto(imagem)?.original_image_url);
    if (id === "" || id.includes("|") || !/^https:\/\//i.test(url)) return new Map();
    fotos.set(`whatsapp:${id}`, url);
  }
  return fotos;
}

export function adaptarCatalogo(
  produtos: readonly ProdutoDoWhatsApp[],
  opcoes: { moeda: string; t: Tradutor; agora?: Date },
): CatalogoAdaptado {
  const { moeda, t } = opcoes;
  const saida: CatalogoAdaptado = { registros: [], recusados: [], urls: new Map(), nomes: new Map() };
  const vistos = new Set<string>();

  for (const produto of produtos) {
    // A paginação pode repetir um produto quando o catálogo muda no meio da leitura.
    if (vistos.has(produto.id)) continue;
    vistos.add(produto.id);
    if (foraDoCatalogo(produto)) continue;

    const nome = texto(produto.name);
    if (nome !== "") saida.nomes.set(produto.id, nome);
    const recusar = (motivo: string) => saida.recusados.push({ id_externo: produto.id, motivo });

    if (situacao(produto) !== "APPROVED") {
      recusar(t("o WhatsApp não informou se este produto está aprovado"));
      continue;
    }

    const bruto = texto(produto.price);
    let preco_cents = "";
    if (bruto !== "" && !/^0+$/.test(bruto)) {
      const centavos = milesimosParaCentavos(bruto);
      if (centavos === null) {
        recusar(t("o preço deste produto no WhatsApp não foi reconhecido"));
        continue;
      }
      const moedaDoProduto = texto(produto.currency).toUpperCase();
      if (moedaDoProduto !== moeda.toUpperCase()) {
        recusar(
          t("o preço está em {moeda}, e a moeda desta empresa é {esperada}")
            .replace("{moeda}", () => moedaDoProduto || "?")
            .replace("{esperada}", () => moeda.toUpperCase()),
        );
        continue;
      }
      preco_cents = String(precoDaPromocao(produto.sale_price, centavos, opcoes.agora ?? new Date()) ?? centavos);
    }

    const fotos = fotosDoProduto(produto);
    for (const [identidade, url] of fotos) saida.urls.set(identidade, url);

    saida.registros.push({
      id_externo: produto.id,
      nome,
      descricao: typeof produto.description === "string" ? produto.description : "",
      preco_cents,
      fotos: [...fotos.keys()],
    });
  }
  return saida;
}
