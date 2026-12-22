import "server-only";

import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

import { BUCKET_DO_AVATAR_DO_PERFIL, caminhoDoAvatarGravado } from "./avatar";
import { limparPastaDoAvatar } from "./avatar-pasta";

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

/** O arquivo da foto gravada AGORA, direto da conta (a sessão pode estar em cache). `lida: false` = não deu para saber. */
export async function lerAvatarGravado(userId: string): Promise<{ lida: true; caminho: string | null } | { lida: false }> {
  try {
    const { data, error } = await createAdminClient().auth.admin.getUserById(userId);
    if (error || !data.user) throw error ?? new Error("conta não encontrada");
    const url: unknown = data.user.user_metadata?.avatar_url;
    return { lida: true, caminho: caminhoDoAvatarGravado(typeof url === "string" ? url : null, userId) };
  } catch (err) {
    logger.warn("[profile/avatar] foto atual não lida", {
      user_id: userId,
      detalhe: err instanceof Error ? err.message : String(err),
    });
    return { lida: false };
  }
}

/**
 * Depois de gravar: apaga da pasta da pessoa o que não é a foto atual.
 *
 * Dois envios simultâneos: `substituidos` são os que este pedido SABE que saíram de uso (o que
 * estava gravado antes dele e, se outro envio gravou por cima, o dele próprio) e saem na hora. Um
 * arquivo recente que não se conhece pode ser de um envio que ainda vai gravar: fica.
 */
export async function limparAvataresForaDeUso(userId: string, substituidos: Array<string | null>): Promise<void> {
  const agora = await lerAvatarGravado(userId);
  // Sem saber qual é a atual, nada se apaga além do que o chamador já apagava.
  if (!agora.lida) return;
  for (const caminho of new Set(substituidos)) {
    if (caminho && caminho !== agora.caminho) await apagarObjetoDoAvatar(caminho);
  }
  await limparPastaDoAvatar(createAdminClient(), userId, { atual: agora.caminho });
}
