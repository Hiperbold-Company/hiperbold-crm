/** Validação do upload outbound (Onda 2). Allowlist por categoria + cap 50MB. */
import { recusaDeAnexoGrande } from "@/lib/messaging/media/types";

export type MessageKind = "image" | "video" | "audio" | "document";

/**
 * Caminho do NOSSO Storage em forma que não escapa do prefixo que o chamador
 * espera. As chaves do Storage são literais, mas o caminho vira URL quando o
 * canal baixa o arquivo, e o parser de URL colapsa `..` (inclusive `%2e%2e`):
 * `{org}/{conv}/../../{outraOrg}/...` passa num `startsWith` e entrega o arquivo
 * de outra organização (D-149). Recusa `..`, `.`, segmento vazio (`//`), barra
 * invertida, `%` e caractere de controle. Os caminhos legítimos são gerados no
 * servidor (`{mensagem}.{ext}` e `out-{uuid}.{ext}`), nenhum precisa disso.
 */
function caminhoNormalizado(path: unknown): path is string {
  if (typeof path !== "string" || path.length === 0) return false;
  // Controle em chave de storage é sempre ataque.
  if (/[\\%\x00-\x1f\x7f]/.test(path)) return false;
  return path.split("/").every((segmento) => segmento !== "" && segmento !== "." && segmento !== "..");
}

/**
 * Leitura por service role: a organização vem da autorização no backend.
 * Os escritores também guardam PDFs em `{org}/{proposta}.pdf`, então não se
 * exige pasta de conversa. O SDK concatena o path na URL de sign/download:
 * recuse escapes e separadores ambíguos, sem normalizar para outro objeto.
 */
export function isMediaPathInOrganization(path: string, orgId: string): boolean {
  const segmentos = path.split("/");
  if (segmentos.length < 2 || segmentos[0] !== orgId) return false;
  if (/[%\\?#\p{Cc}]/u.test(path) || path.endsWith(" ")) return false;
  return segmentos.every((segmento) => segmento !== "" && segmento !== "." && segmento !== "..");
}

/**
 * Posse do objeto para envio: o path DEVE estar sob {org}/{conversation}/ e ser
 * normalizado (sem `..`, `//`, barra invertida, `%`, controle).
 *
 * Morava dentro do módulo de transporte do provider legado e não tinha nada a
 * ver com o canal: valida um path do NOSSO Storage, antes de qualquer coisa
 * tocar um provider. Ficar lá obrigava o handler de envio a importar do módulo
 * do provider — o acoplamento que o invariante 1 de
 * `docs/doctrine/restricao-de-canal.md` proíbe.
 */
export function isMediaPathOwnedBy(path: string, orgId: string, conversationId: string): boolean {
  if (!caminhoNormalizado(path)) return false;
  if (!caminhoNormalizado(`${orgId}/${conversationId}`)) return false;
  return path.startsWith(`${orgId}/${conversationId}/`);
}

/**
 * A mesma régua para o anexo do negócio (#3229): o objeto mora sob
 * `{org}/leads/{lead}/…` no `internal-media`. Quem assina ou remove com o
 * cliente admin confere isto antes — o banco também prende o caminho
 * (`crm_lead_attachments_storage_path_check`), e as duas camadas não se
 * substituem.
 */
export function isLeadAttachmentPathOwnedBy(path: string, orgId: string, leadId: string): boolean {
  return isMediaPathOwnedBy(path, orgId, `leads/${leadId}`);
}

/**
 * A pasta da cópia ÚNICA de cada material da empresa em `whatsapp-media`:
 * `{org}/materiais/{material}-{arquivo}`. Uma cópia por material (não por
 * conversa): o mesmo arquivo serve a todas as conversas da organização.
 */
export const PASTA_DOS_MATERIAIS_NO_ENVIO = "materiais";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** `{material}-{arquivo do upload}.{ext}` — a forma que só o servidor gera. */
const FORMA_DA_COPIA_DO_MATERIAL = new RegExp(`^(${UUID})-${UUID}\\.[a-z0-9]{1,8}$`);

/**
 * A mesma régua para a cópia do material da empresa: o objeto mora sob
 * `{org}/materiais/` no `whatsapp-media`, um segmento só, na forma
 * `{material}-{arquivo}.{ext}`. Com `materialId`, só a cópia DAQUELE material.
 * Outra organização, outro prefixo, subpasta ou escape: recusa.
 */
export function isMaterialMediaPathOwnedBy(path: string, orgId: string, materialId?: string): boolean {
  if (!isMediaPathOwnedBy(path, orgId, PASTA_DOS_MATERIAIS_NO_ENVIO)) return false;
  const resto = path.slice(`${orgId}/${PASTA_DOS_MATERIAIS_NO_ENVIO}/`.length);
  const forma = FORMA_DA_COPIA_DO_MATERIAL.exec(resto);
  if (!forma) return false;
  return materialId === undefined || forma[1] === materialId.toLowerCase();
}

/**
 * A mesma régua para a imagem da campanha (migration 1091): o objeto mora sob
 * `{org}/campanhas/{campanha}/…` no `whatsapp-media`. O banco também prende o
 * caminho (`campaigns_media_storage_path_check`); as duas camadas não se
 * substituem.
 */
export function isCampaignMediaPathOwnedBy(path: string, orgId: string, campaignId: string): boolean {
  if (!isMediaPathOwnedBy(path, orgId, `campanhas/${campaignId}`)) return false;
  // Um segmento só depois do prefixo, como o CHECK do banco: o servidor nunca
  // grava subpasta ali.
  return !path.slice(`${orgId}/campanhas/${campaignId}/`.length).includes("/");
}

/** Mesma conferência só pela organização, para quem não conhece a conversa. */
export function isMediaPathOfOrg(path: string, orgId: string): boolean {
  if (!caminhoNormalizado(path) || !caminhoNormalizado(orgId)) return false;
  return path.startsWith(`${orgId}/`);
}

export const DOCUMENT_MIMES: ReadonlySet<string> = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
  "application/zip",
]);

/**
 * Alguns navegadores entregam um `File` de imagem com `type` vazio ou genérico,
 * apesar de o nome preservar uma extensão conhecida. Não é seguro aceitar uma
 * extensão qualquer: só recuperamos os formatos de imagem que o envio já
 * conhece, e mantemos o MIME declarado quando ele é específico.
 */
const MIME_DE_IMAGEM_PELA_EXTENSAO: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};

/** Os primeiros bytes confirmam o formato que a extensão sugeriu. SVG nunca entra. */
function bytesConfirmam(mime: string, b: Uint8Array): boolean {
  const igual = (assinatura: number[], desde = 0) =>
    assinatura.every((v, i) => b[desde + i] === v);
  switch (mime) {
    case "image/jpeg":
      return igual([0xff, 0xd8, 0xff]);
    case "image/png":
      return igual([0x89, 0x50, 0x4e, 0x47]);
    case "image/gif":
      return igual([0x47, 0x49, 0x46, 0x38]);
    case "image/webp":
      // RIFF....WEBP
      return igual([0x52, 0x49, 0x46, 0x46]) && igual([0x57, 0x45, 0x42, 0x50], 8);
    default:
      return false;
  }
}

/**
 * `primeirosBytes` (ao menos 12) é obrigatório para a recuperação pela
 * extensão: sem eles, ou se não baterem com o formato, o tipo NÃO é recuperado
 * e o arquivo cai no `application/octet-stream`, que a validação recusa.
 */
export function mimeParaUpload(
  mimeDeclarado: string,
  nomeDoArquivo: string,
  primeirosBytes?: Uint8Array,
): string {
  const base = mimeDeclarado.split(";")[0]!.trim().toLowerCase();
  // MIME específico volta como veio, com os parâmetros: a nota de voz do
  // Firefox depende do `codecs=opus` (ver voice-transcode.ts).
  if (base && base !== "application/octet-stream") return mimeDeclarado;

  const extensao = nomeDoArquivo.trim().split(".").at(-1)?.toLowerCase() ?? "";
  const porExtensao = MIME_DE_IMAGEM_PELA_EXTENSAO[extensao];
  if (porExtensao && primeirosBytes && bytesConfirmam(porExtensao, primeirosBytes)) {
    return porExtensao;
  }
  return base || "application/octet-stream";
}

/**
 * Classe de mídia a partir do MIME — o MESMO corte que a validação do upload
 * faz, exposto para o render.
 *
 * A nota interna (issue #1863, F3) guarda só o mime GRAVADO, sem coluna `type`
 * como `messages`: uma coluna que espelha esta função é coluna que pode divergir
 * da função. Quem renderiza o anexo da nota chama isto — e como é a mesma
 * função, um mime aceito no upload é necessariamente renderizado depois.
 *
 * `null` = mime que o upload NÃO aceita: quem renderiza cai em documento, que é
 * o fallback que sempre dá para baixar o arquivo.
 */
export function kindFromMime(mime: string): MessageKind | null {
  const base = (mime || "").split(";")[0]!.trim().toLowerCase();
  if (base.startsWith("image/")) return "image";
  if (base.startsWith("video/")) return "video";
  if (base.startsWith("audio/")) return "audio";
  if (DOCUMENT_MIMES.has(base)) return "document";
  return null;
}

type Ok = { ok: true; kind: MessageKind };
type Fail = { ok: false; code: "unsupported_media_type" | "payload_too_large" | "validation_failed"; message: string };

export function validateOutboundMedia(mime: string, sizeBytes: number): Ok | Fail {
  if (!sizeBytes || sizeBytes <= 0) {
    return { ok: false, code: "validation_failed", message: "Arquivo vazio." };
  }
  if (recusaDeAnexoGrande(sizeBytes)) {
    return { ok: false, code: "payload_too_large", message: "Arquivo acima de 50MB." };
  }
  const base = mime.split(";")[0]!.trim().toLowerCase();
  // SVG é documento com script: servido pela origem do CRM, roda no navegador de
  // quem abre (D-095). O WhatsApp também não o trata como imagem.
  if (base === "image/svg+xml") {
    return { ok: false, code: "unsupported_media_type", message: "Tipo de arquivo não suportado." };
  }
  const kind = kindFromMime(mime);
  if (kind) return { ok: true, kind };
  return { ok: false, code: "unsupported_media_type", message: "Tipo de arquivo não suportado." };
}
