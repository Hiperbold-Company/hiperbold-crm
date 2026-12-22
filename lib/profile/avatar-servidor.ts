import "server-only";

import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

import { BUCKET_DO_AVATAR_DO_PERFIL, caminhoDoAvatarGravado } from "./avatar";

/**
 * Apaga o arquivo que o perfil deixou de usar, só na pasta da própria pessoa.
 * Nunca falha quem chama: aqui a foto nova (ou nenhuma) já está gravada, e o pior caso é um
 * arquivo órfão de até 2 MB.
 */
export async function apagarAvatarAnterior(url: string | null | undefined, userId: string): Promise<void> {
  const caminho = caminhoDoAvatarGravado(url, userId);
  if (!caminho) return;
  await apagarObjetoDoAvatar(caminho);
}

export async function apagarObjetoDoAvatar(caminho: string): Promise<void> {
  try {
    const { error } = await createAdminClient().storage.from(BUCKET_DO_AVATAR_DO_PERFIL).remove([caminho]);
    if (error) throw error;
  } catch (err) {
    logger.warn("[profile/avatar] arquivo ficou órfão", {
      caminho,
      detalhe: err instanceof Error ? err.message : String(err),
    });
  }
}
