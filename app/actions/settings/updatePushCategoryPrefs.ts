"use server";

/**
 * GRAVAR QUAIS CATEGORIAS CHEGAM POR PUSH — a metade que o envio lê.
 *
 * O push com o site fechado sai do servidor (`lib/notifications/web_push.ts`),
 * que não enxerga o `localStorage` da tela. A escolha da pessoa vai para o
 * `raw_user_meta_data` dela, como o lembrete de tarefa
 * (`updateTaskReminderPrefs.ts`): sem migration, cada pessoa grava a sua, e o
 * envio lê via `service_role`.
 *
 * O objeto inteiro é regravado a cada chamada; `updateUser` faz merge por
 * chave de topo, então o resto do metadata não é tocado.
 */
import { revalidatePath } from "next/cache";

import { audit } from "@/lib/audit";
import { invalidarUsuario } from "@/lib/auth/cache-curto";
import { loadAuthUser } from "@/lib/auth/server";
import { supportWriteError } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import {
  CHAVE_DO_PUSH_POR_CATEGORIA,
  lerPushPorCategoria,
  pushPorCategoriaSchema,
  type PushPorCategoria,
} from "@/lib/notifications/push-por-categoria";
import { createClient } from "@/lib/supabase/server";

/** Códigos, e não frases: a tela traduz. */
export type ErroDoPushPorCategoria = "sessao" | "somente_leitura" | "validacao" | "falha";

export type RespostaDoPushPorCategoria =
  | { ok: true; preferencia: PushPorCategoria }
  | { ok: false; erro: ErroDoPushPorCategoria };

export async function updatePushCategoryPrefs(
  input: PushPorCategoria,
): Promise<RespostaDoPushPorCategoria> {
  const parsed = pushPorCategoriaSchema.safeParse(input);
  if (!parsed.success) return { ok: false, erro: "validacao" };

  const authUser = await loadAuthUser();
  if (!authUser) return { ok: false, erro: "sessao" };
  if (supportWriteError(authUser.support)) return { ok: false, erro: "somente_leitura" };

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({
    data: { [CHAVE_DO_PUSH_POR_CATEGORIA]: parsed.data },
  });
  // #3696: o `getUser` vai para o cache curto; outra sessão da pessoa leria o metadata velho.
  invalidarUsuario(authUser.id);
  if (error) {
    logger.error("[push-category-prefs] updateUser falhou", {
      user_id: authUser.id,
      error: error.message,
    });
    return { ok: false, erro: "falha" };
  }

  await audit({
    action: "user.push_category_prefs_updated",
    actorUserId: authUser.id,
    organizationId: null,
    resourceType: "user",
    resourceId: authUser.id,
    metadata: { ...parsed.data },
  });

  revalidatePath("/app/settings/notifications");
  return { ok: true, preferencia: parsed.data as PushPorCategoria };
}

/**
 * O que a tela mostra ao abrir — a preferência gravada, já normalizada pelo
 * MESMO leitor que o envio usa. Sem sessão, o padrão (tudo ligado).
 */
export async function carregarPushPorCategoria(): Promise<PushPorCategoria> {
  const authUser = await loadAuthUser();
  if (!authUser) return lerPushPorCategoria(undefined);
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  return lerPushPorCategoria(data.user?.user_metadata ?? undefined);
}
