/**
 * O ANEXO DA MENSAGEM AGENDADA (migration 1302), do lado do servidor.
 *
 * O arquivo sobe antes, por `POST /conversations/:id/media`, e aqui só se
 * confere: é da pasta desta organização e DESTA conversa, existe, e é de um tipo
 * que se pode agendar. Tipo e tamanho saem do Storage, nunca do pedido.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { nomeDeArquivoLimpo } from "@/lib/messaging/media/nome-de-arquivo";
import { isMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";

import { tipoAgendavel, tipoBase } from "./regras";

export const BUCKET_DO_ANEXO = "whatsapp-media";

export interface AnexoDaAgendada {
  storagePath: string;
  filename: string | null;
  mime: string;
  sizeBytes: number;
}

export const MENSAGEM_ANEXO_NAO_ENCONTRADO = "O arquivo não foi encontrado. Escolha o arquivo de novo.";
export const MENSAGEM_TIPO_NAO_AGENDAVEL = "Não dá para agendar este tipo";

/** O Storage responde a ausência com 404, ou com HTTP 400 e `statusCode: "404"` no corpo. */
export function arquivoAusente(erro: unknown): boolean {
  const e = erro as { status?: unknown; statusCode?: unknown } | null;
  return String(e?.statusCode ?? "") === "404" || (e?.statusCode == null && e?.status === 404);
}

/**
 * O objeto no Storage. `null` = ausência CONFIRMADA. Qualquer outra falha lança:
 * uma queda do Storage não pode virar "o anexo foi apagado".
 */
export async function lerObjetoDoAnexo(
  servico: SupabaseClient,
  caminho: string,
): Promise<{ mime: string; sizeBytes: number } | null> {
  const { data, error } = await servico.storage.from(BUCKET_DO_ANEXO).info(caminho);
  if (error) {
    if (arquivoAusente(error)) return null;
    throw new Error(`anexo: ${error.message}`);
  }
  return { mime: tipoBase(data.contentType), sizeBytes: Number(data.size ?? 0) };
}

export type AnexoConferido =
  | { ok: true; anexo: AnexoDaAgendada }
  | { ok: false; codigo: "anexo_nao_encontrado" | "anexo_tipo"; mensagem: string };

export async function conferirAnexo(
  servico: SupabaseClient,
  alvo: { organizationId: string; conversationId: string },
  pedido: { storage_path: string; media_filename?: string | null },
): Promise<AnexoConferido> {
  // Arquivo de outra empresa ou de outra conversa: a mesma resposta de arquivo
  // que não existe, sem tocar no Storage.
  const naoEncontrado = {
    ok: false as const,
    codigo: "anexo_nao_encontrado" as const,
    mensagem: MENSAGEM_ANEXO_NAO_ENCONTRADO,
  };
  if (!isMediaPathOwnedBy(pedido.storage_path, alvo.organizationId, alvo.conversationId)) return naoEncontrado;
  const objeto = await lerObjetoDoAnexo(servico, pedido.storage_path);
  if (!objeto || objeto.sizeBytes <= 0) return naoEncontrado;
  if (!tipoAgendavel(objeto.mime)) {
    return { ok: false, codigo: "anexo_tipo", mensagem: MENSAGEM_TIPO_NAO_AGENDAVEL };
  }
  return {
    ok: true,
    anexo: {
      storagePath: pedido.storage_path,
      filename: nomeDeArquivoLimpo(pedido.media_filename),
      mime: objeto.mime,
      sizeBytes: objeto.sizeBytes,
    },
  };
}
