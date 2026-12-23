import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import { BUCKET_DO_AVATAR_DO_PERFIL, caminhoDoAvatar } from "./avatar";

const FORMA_DE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGINA = 100;
/** Tempo de sobra entre outro envio subir o arquivo e gravar a foto. */
const ENVIO_EM_CURSO_MS = 10 * 60_000;

/**
 * Apaga arquivos de `perfil/<usuário>/`, com o cliente de SERVIÇO. Nunca lança: a falha vai para o
 * log com o usuário, porque quem chama já concluiu o que importa.
 *
 * Sem `manter`, sai a pasta inteira (o login foi excluído). Com ele, ficam a foto `atual` e o que
 * outro envio acabou de subir e ainda não gravou.
 */
export async function limparPastaDoAvatar(
  servico: SupabaseClient,
  userId: string,
  manter?: { atual: string | null },
): Promise<void> {
  // Id vazio ou torto viraria a pasta de todo mundo.
  if (!FORMA_DE_UUID.test(userId)) return;
  try {
    const bucket = servico.storage.from(BUCKET_DO_AVATAR_DO_PERFIL);
    const pasta = caminhoDoAvatar(userId, "").slice(0, -1);
    const sobram: string[] = [];
    // Lista tudo antes de apagar: apagar no meio desloca a página seguinte.
    for (let offset = 0; ; offset += PAGINA) {
      const { data, error } = await bucket.list(pasta, { limit: PAGINA, offset });
      if (error) throw error;
      for (const arquivo of data) {
        const caminho = caminhoDoAvatar(userId, arquivo.name);
        if (manter) {
          const idade = Date.now() - Date.parse(arquivo.created_at ?? "");
          if (caminho === manter.atual || !(idade > ENVIO_EM_CURSO_MS)) continue;
        }
        sobram.push(caminho);
      }
      if (data.length < PAGINA) break;
    }
    if (sobram.length === 0) return;
    const { error } = await bucket.remove(sobram);
    if (error) throw error;
  } catch (err) {
    logger.warn("[profile/avatar] arquivos da foto do perfil não foram apagados", {
      user_id: userId,
      detalhe: err instanceof Error ? err.message : String(err),
    });
  }
}
