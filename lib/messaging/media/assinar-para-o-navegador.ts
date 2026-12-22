/**
 * Link assinado de anexo que vai ao navegador (nota, anexo do negócio, MCP).
 *
 * O Storage serve pelo tipo do OBJETO: HTML ou SVG abririam como página. Só abre
 * na aba o que a linha E o objeto dizem ser exibível; o resto, inclusive tipo
 * ausente ou que não deu para conferir, sai com `download`
 * (`Content-Disposition: attachment`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { mimeInlineSeguro } from "./entrega-segura";

type Bucket = Pick<ReturnType<SupabaseClient["storage"]["from"]>, "createSignedUrl" | "info">;

/** O que a aba mostra: o mesmo da mídia de mensagem, e PDF (comprovante abre como sempre abriu). */
const exibivel = (mime: string | null | undefined) =>
  mimeInlineSeguro(mime) || (mime ?? "").split(";")[0]!.trim().toLowerCase() === "application/pdf";

async function tipoDoObjeto(bucket: Bucket, caminho: string): Promise<string | null> {
  try {
    const { data } = await bucket.info(caminho);
    return data?.contentType ?? null;
  } catch {
    return null;
  }
}

export async function assinarParaONavegador(
  bucket: Bucket,
  caminho: string,
  validadeS: number,
  mime: string | null | undefined,
) {
  const emLinha = exibivel(mime) && exibivel(await tipoDoObjeto(bucket, caminho));
  return emLinha
    ? bucket.createSignedUrl(caminho, validadeS)
    : bucket.createSignedUrl(caminho, validadeS, { download: true });
}
