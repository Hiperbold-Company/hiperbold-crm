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
  // eslint-disable-next-line no-control-regex
  const limpo = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
  return limpo === "" || limpo === "." || limpo === ".." ? "imagem" : limpo;
}
