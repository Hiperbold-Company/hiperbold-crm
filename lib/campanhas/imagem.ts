/**
 * A IMAGEM DA CAMPANHA (migration 1091) — as réguas puras.
 *
 * Uma imagem por campanha, só JPG ou PNG, até 5 MB (o limite da Meta para
 * imagem; o mesmo nos dois caminhos, oficial e não oficial). O objeto mora no
 * bucket `whatsapp-media`, em `{org}/campanhas/{campanha}/{uuid}.{jpg|png}`, e o
 * banco prende esse prefixo (`campaigns_media_storage_path_check`).
 *
 * O tipo vem dos BYTES, nunca do `type` que o navegador declara: um executável
 * renomeado para `.jpg` chega com `image/jpeg`.
 *
 * Sem I/O: a rota de upload, o PATCH da campanha e o envio importam daqui.
 */
import { isCampaignMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";

import { baloesDaCampanha } from "./baloes";

/** O vocabulário do CHECK `campaigns_media_mime_check` (vigiado pelo invariante de vocabulário). */
export const MIMES_DA_IMAGEM_DA_CAMPANHA = ["image/jpeg", "image/png"] as const;
export type MimeDaImagemDaCampanha = (typeof MIMES_DA_IMAGEM_DA_CAMPANHA)[number];

/** 5 MB — o teto da Meta para imagem. O CHECK `campaigns_media_size_check` usa o mesmo número. */
export const TETO_DA_IMAGEM_BYTES = 5 * 1024 * 1024;

/** O bucket da imagem: o mesmo da mídia das conversas, que o envio já sabe assinar. */
export const BUCKET_DA_IMAGEM_DA_CAMPANHA = "whatsapp-media";

/**
 * Validade do link assinado que o canal oficial baixa como cabeçalho do modelo.
 * Curta de propósito: o link nasce na hora do envio, e o mesmo prazo do envio
 * de mídia da conversa (`_handler.ts`, 600 s) cobre o download pela plataforma.
 */
export const VALIDADE_DO_LINK_DA_IMAGEM_S = 600;

const JPEG = [0xff, 0xd8, 0xff] as const;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function comecaCom(bytes: Uint8Array, assinatura: readonly number[]): boolean {
  if (bytes.length < assinatura.length) return false;
  return assinatura.every((b, i) => bytes[i] === b);
}

/** O tipo pela assinatura dos bytes; `null` para tudo que não é JPG nem PNG. */
export function detectarImagem(bytes: Uint8Array): MimeDaImagemDaCampanha | null {
  if (comecaCom(bytes, JPEG)) return "image/jpeg";
  if (comecaCom(bytes, PNG)) return "image/png";
  return null;
}

export function extensaoDaImagem(mime: MimeDaImagemDaCampanha): "jpg" | "png" {
  return mime === "image/png" ? "png" : "jpg";
}

/**
 * O nome original, só para EXIBIR (nunca vira caminho): sem pasta, sem
 * caractere de controle, até 200 caracteres. Vazio vira `imagem`.
 */
export function nomeDeExibicaoDaImagem(nome: string | null | undefined): string {
  const base = (nome ?? "").split(/[\\/]/).pop() ?? "";
  const limpo = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
  return limpo === "" || limpo === "." || limpo === ".." ? "imagem" : limpo;
}

/**
 * A LEGENDA (D-251): com imagem, o texto da campanha não oficial vai como
 * legenda, e a legenda do WhatsApp vai até 1024 caracteres. Acima disso o canal
 * recusa ou corta. Uma regra só para o PATCH, a preparação e a tela.
 */
export const TETO_DA_LEGENDA = 1024;

/** O texto passa do teto da legenda? Mede sem os espaços das pontas, como o envio. */
export function legendaPassaDoTeto(texto: string): boolean {
  return texto.trim().length > TETO_DA_LEGENDA;
}

/**
 * O pedaço do texto que vai como LEGENDA. Com a divisão em balões ligada, só o
 * 1º balão acompanha a imagem (`pedidoDoBalao`); os demais saem como texto. A
 * divisão é a MESMA do envio (`baloesDaCampanha`), para a régua medir o que o
 * aparelho do cliente recebe. Desligada, é o texto inteiro.
 */
export function textoQueViraLegenda(texto: string, dividir: boolean): string {
  return baloesDaCampanha(texto, dividir)[0] ?? texto;
}

/** A régua completa: o que vira legenda passa do teto? */
export function legendaDoTextoPassaDoTeto(texto: string, dividir: boolean): boolean {
  return legendaPassaDoTeto(textoQueViraLegenda(texto, dividir));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOME_DA_IMAGEM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png)$/i;

/**
 * A campanha dona do caminho, reconhecida só pela ORGANIZAÇÃO — para quem tem a
 * mensagem e não a campanha (o encaminhamento, D-251). Exatamente
 * `{org}/campanhas/{uuid}/{uuid}.{jpg|png}`, o que o servidor grava; `null` para
 * qualquer outra coisa. Os escapes (`..`, `//`, `%`, barra invertida, controle)
 * são recusados pela mesma régua de posse da campanha.
 */
export function campanhaDoCaminhoDaImagem(path: string, orgId: string): string | null {
  if (typeof path !== "string" || typeof orgId !== "string" || orgId === "") return null;
  const segmentos = path.split("/");
  if (segmentos.length !== 4) return null;
  const [org, pasta, campanha, nome] = segmentos as [string, string, string, string];
  if (org !== orgId || pasta !== "campanhas") return null;
  if (!UUID.test(campanha) || !NOME_DA_IMAGEM.test(nome)) return null;
  return isCampaignMediaPathOwnedBy(path, orgId, campanha) ? campanha : null;
}
