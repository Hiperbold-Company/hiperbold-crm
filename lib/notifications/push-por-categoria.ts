/**
 * PREFERÊNCIA DE PUSH POR CATEGORIA, NO SERVIDOR E POR PESSOA.
 *
 * As categorias da tela de Notificações (`./prefs.ts`) moram no `localStorage`:
 * decidem o que a ABA ABERTA faz. O push com o site fechado sai do servidor
 * (`./web_push.ts`), que não lê o navegador de ninguém — então, sem esta
 * preferência, ele saía para todo aparelho inscrito sem olhar a categoria, e
 * quem queria só "Tarefa vencendo" era obrigado a receber toda mensagem.
 *
 * Mora no `raw_user_meta_data` da pessoa, como o lembrete de tarefa
 * (`lib/tarefas/preferencia-de-lembrete.ts`): sem migration, gravada pela
 * própria pessoa e lida pelo envio via `service_role`.
 *
 * Módulo PURO (Zod e tipos): a tela e o servidor importam daqui, e a schema
 * não pode morar no arquivo `"use server"` (só exporta função async).
 *
 * O METADATA É DADO ALHEIO: o leitor nunca lança e, campo a campo, volta ao
 * padrão — e o padrão é TUDO LIGADO, para ninguém que já usa o Push perder
 * aviso por causa desta mudança.
 */
import { z } from "zod";

import { NOTIFY_UI_CATEGORIES, type NotifyCategory } from "./prefs";

/** Onde a preferência é gravada no `raw_user_meta_data` da pessoa. */
export const CHAVE_DO_PUSH_POR_CATEGORIA = "push_por_categoria";

export type PushPorCategoria = Record<NotifyCategory, boolean>;

export function pushPorCategoriaPadrao(): PushPorCategoria {
  const padrao = {} as PushPorCategoria;
  for (const categoria of NOTIFY_UI_CATEGORIES) padrao[categoria] = true;
  return padrao;
}

/**
 * O que a action de gravar aceita (Server Action é endpoint público: o tipo do
 * parâmetro não chega ao servidor). Todas as categorias, todas booleanas, e
 * nenhuma chave a mais.
 */
export const pushPorCategoriaSchema = z
  .object(
    Object.fromEntries(NOTIFY_UI_CATEGORIES.map((c) => [c, z.boolean()])) as Record<
      NotifyCategory,
      z.ZodBoolean
    >,
  )
  .strict();

/**
 * Lê a preferência do objeto inteiro de metadata (`user_metadata`), com
 * tolerância total: valor ausente ou torto volta ao padrão daquela categoria.
 */
export function lerPushPorCategoria(metadata: unknown): PushPorCategoria {
  const padrao = pushPorCategoriaPadrao();
  if (typeof metadata !== "object" || metadata === null) return padrao;
  const cru = (metadata as Record<string, unknown>)[CHAVE_DO_PUSH_POR_CATEGORIA];
  if (typeof cru !== "object" || cru === null) return padrao;
  const p = cru as Record<string, unknown>;
  for (const categoria of NOTIFY_UI_CATEGORIES) {
    const valor = p[categoria];
    if (typeof valor === "boolean") padrao[categoria] = valor;
  }
  return padrao;
}
