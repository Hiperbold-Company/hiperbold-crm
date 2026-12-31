/**
 * O que o cliente DIGITOU numa linha de `messages`, para quem manda o `body` cru a um modelo.
 *
 * Num documento, alguns canais gravam o NOME DO ARQUIVO no `body` (medido em produção), e o nome é
 * escrito por quem enviou, não é fala. Aqui ele cai; a legenda digitada fica. Vale para todo agente:
 * nome de arquivo não ajuda clima, resumo nem conhecimento. O documento que NÓS enviamos não muda.
 */
import { legendaDigitada } from "@/lib/agent-engine/edge/crm/moldura-de-midia";
import { nomeOriginalDaMensagem } from "@/lib/messaging/media/nome-de-arquivo";

export function ehMimeDePdf(mime: string | null | undefined): boolean {
  return (mime ?? "").split(";")[0]!.trim().toLowerCase() === "application/pdf";
}

/** O arquivo é um PDF pelo CONTEÚDO, qualquer que seja o tipo declarado? */
export function ehConteudoDePdf(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
}

/**
 * Documento (PDF, Word, planilha) que o CLIENTE mandou, inclusive o PDF que chegou rotulado como
 * imagem. Sem `direction`, a linha vale como recebida.
 */
export function ehDocumentoDoCliente(m: {
  type?: string | null;
  direction?: string | null;
  media_mime?: string | null;
}): boolean {
  return m.direction !== "outbound" && (m.type === "document" || ehMimeDePdf(m.media_mime));
}

export function corpoDigitado(m: {
  type?: string | null;
  direction?: string | null;
  media_mime?: string | null;
  body: string | null;
  metadata?: unknown;
}): string | null {
  return ehDocumentoDoCliente(m) ? legendaDigitada(m.body, nomeOriginalDaMensagem(m.metadata)) : m.body;
}
