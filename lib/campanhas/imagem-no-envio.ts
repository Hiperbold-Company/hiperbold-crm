/**
 * A IMAGEM DA CAMPANHA NO ENVIO (migration 1091) — a mesma montagem para a
 * rodada (`rodada.ts`) e para o envio de teste (`acoes.ts`): o teste manda o que
 * o despacho mandaria.
 *
 * - Número por QR (texto livre): o 1º balão vai como IMAGEM com o texto de
 *   legenda; com a divisão em balões, os seguintes vão como texto.
 * - Número oficial (modelo): a imagem é o cabeçalho do modelo, por um link
 *   assinado gerado AQUI, na hora do envio, com prazo curto
 *   (`VALIDADE_DO_LINK_DA_IMAGEM_S`). Nunca na preparação: o destinatário pode
 *   sair horas depois, e o link congelado já teria vencido.
 *
 * O handler de envio só aceita o caminho da campanha com o
 * `ctx.midiaDaCampanha` que quem chama daqui monta (`HandlerCtx`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { slotKey } from "@/lib/channels/meta/build-components";
import type { SendMessageInput } from "@/lib/schemas";

import { BUCKET_DA_IMAGEM_DA_CAMPANHA, VALIDADE_DO_LINK_DA_IMAGEM_S } from "./imagem";
import type { ConteudoDoEnvio } from "./modelo";

export interface ImagemDaCampanha {
  storage_path: string;
  mime: string;
  filename: string | null;
  size_bytes: number | null;
}

/** As colunas da imagem como a campanha as guarda. */
export interface ColunasDaImagem {
  media_storage_path?: string | null;
  media_mime?: string | null;
  media_filename?: string | null;
  media_size_bytes?: number | null;
}

/** A chave do valor do cabeçalho de mídia do modelo (`header:1`). */
export const CHAVE_DO_CABECALHO_DE_IMAGEM = slotKey({ kind: "header" }, "1");

export function imagemDaCampanha(c: ColunasDaImagem): ImagemDaCampanha | null {
  if (!c.media_storage_path || !c.media_mime) return null;
  return {
    storage_path: c.media_storage_path,
    mime: c.media_mime,
    filename: c.media_filename ?? null,
    size_bytes: c.media_size_bytes ?? null,
  };
}

/** O link assinado, curto, que a plataforma baixa como cabeçalho do modelo. */
export async function linkDaImagemParaOCabecalho(admin: SupabaseClient, caminho: string): Promise<string> {
  const { data, error } = await admin.storage
    .from(BUCKET_DA_IMAGEM_DA_CAMPANHA)
    .createSignedUrl(caminho, VALIDADE_DO_LINK_DA_IMAGEM_S);
  if (error || !data?.signedUrl) {
    throw new Error(`imagem_da_campanha_sem_link: ${error?.message ?? "sem_url"}`);
  }
  return data.signedUrl;
}

/**
 * O conteúdo com a imagem no cabeçalho do modelo, quando a campanha tem imagem.
 * Texto livre e campanha sem imagem voltam como vieram.
 */
export async function conteudoComCabecalhoDeImagem(
  admin: SupabaseClient,
  conteudo: ConteudoDoEnvio,
  imagem: ImagemDaCampanha | null,
): Promise<ConteudoDoEnvio> {
  if (conteudo.type !== "template" || !imagem) return conteudo;
  const link = await linkDaImagemParaOCabecalho(admin, imagem.storage_path);
  return {
    ...conteudo,
    template_values: { ...conteudo.template_values, [CHAVE_DO_CABECALHO_DE_IMAGEM]: link },
  };
}

/**
 * Os campos do pedido de envio de UM balão. No texto livre com imagem, o 1º
 * balão é a imagem com o texto de legenda; os demais, texto.
 */
export function pedidoDoBalao(
  conteudo: ConteudoDoEnvio,
  texto: string,
  indice: number,
  imagem: ImagemDaCampanha | null,
): Partial<Omit<SendMessageInput, "conversation_id">> {
  if (conteudo.type !== "text") return { ...conteudo };
  // O MIME é o da coluna, que o CHECK do banco prende a image/jpeg|image/png.
  if (imagem && indice === 0) {
    return {
      type: "image",
      body: texto,
      media_storage_path: imagem.storage_path,
      media_mime: imagem.mime,
      ...(imagem.filename ? { media_filename: imagem.filename } : {}),
      ...(imagem.size_bytes ? { media_size_bytes: imagem.size_bytes } : {}),
    };
  }
  return { type: "text", body: texto };
}
