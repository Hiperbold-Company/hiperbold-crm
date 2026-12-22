/**
 * A MARCA DOS EFEITOS de uma mensagem recebida (migration 1273; ideia do oficial #6301,
 * aqui para todos os canais).
 *
 * Gravar a mensagem e rodar o que vem depois dela (opt-out, negócio, pedido de resposta
 * à IA) são passos separados. Se o processo cai entre eles, ou se o banco recusa um dos
 * passos, a reentrega do provedor bate no `23505` da mensagem e nada mais roda: o cliente
 * fica sem resposta, ou o "PARE" dele não vale. A tabela `efeitos_da_entrada` guarda:
 *
 *   sem linha                    ninguém começou;
 *   aberta, `pendentes` nulo     alguém começou e caiu: não se sabe até onde foi;
 *   aberta, com `pendentes`      foi até o fim, e estes passos falharam;
 *   `concluido_em` preenchido    terminou.
 *
 * Quem refaz é `./refazer-efeitos.ts`, chamado pelo cron `webhook-replay`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

export type EfeitoPendente = "opt_out" | "despacho";

/**
 * `minha` = esta chamada reivindicou; `de_outro` = outro processo já começou;
 * `sem_tabela` = a 1273 não foi aplicada, e tudo segue como antes dela; `falhou` = o banco
 * não respondeu.
 */
export type Reivindicacao = "minha" | "de_outro" | "sem_tabela" | "falhou";

function semTabela(error: { code?: string | null } | null | undefined): boolean {
  return error?.code === "42P01" || error?.code === "PGRST205";
}

export async function reivindicarEfeitos(
  admin: SupabaseClient,
  organizationId: string,
  messageId: string,
  pendentes: EfeitoPendente[] | null = null,
): Promise<Reivindicacao> {
  try {
    const { error } = await admin
      .from("efeitos_da_entrada")
      .insert({ message_id: messageId, organization_id: organizationId, ...(pendentes ? { pendentes } : {}) });
    if (!error) return "minha";
    if (error.code === "23505") return "de_outro";
    if (semTabela(error)) return "sem_tabela";
    logger.warn("[efeitos] marca não gravada", { organization_id: organizationId, message_id: messageId, detail: error.message?.slice(0, 160) });
    return "falhou";
  } catch (err) {
    logger.warn("[efeitos] marca não gravada", {
      organization_id: organizationId,
      message_id: messageId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
    return "falhou";
  }
}

/**
 * Fecha a marca, ou anota o que faltou. `false` = não gravou: a linha segue aberta como
 * "caiu no meio", e o que já saiu é reconhecido na retomada (ver `./refazer-efeitos.ts`).
 */
export async function encerrarEfeitos(
  admin: SupabaseClient,
  organizationId: string,
  messageId: string,
  pendentes: EfeitoPendente[],
): Promise<boolean> {
  try {
    const { error } = await admin
      .from("efeitos_da_entrada")
      .update(pendentes.length > 0 ? { pendentes } : { concluido_em: new Date().toISOString(), pendentes: null })
      .eq("organization_id", organizationId)
      .eq("message_id", messageId);
    if (!error) return true;
    logger.warn("[efeitos] desfecho não gravado", { organization_id: organizationId, message_id: messageId, detail: error.message?.slice(0, 160) });
    return false;
  } catch (err) {
    logger.warn("[efeitos] desfecho não gravado", {
      organization_id: organizationId,
      message_id: messageId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
    return false;
  }
}

/** Garante que o que faltou ficou anotado, com ou sem a marca aberta antes. */
export async function anotarPendentes(
  admin: SupabaseClient,
  organizationId: string,
  messageId: string,
  pendentes: EfeitoPendente[],
): Promise<boolean> {
  const r = await reivindicarEfeitos(admin, organizationId, messageId, pendentes);
  if (r === "minha") return true;
  // A primeira tentativa pode ter gravado e só a resposta se perdeu.
  return r === "de_outro" ? encerrarEfeitos(admin, organizationId, messageId, pendentes) : false;
}

/**
 * Apaga as marcas mais velhas que `antes`. A marca só serve enquanto a entrada pode ser
 * retomada. LANÇA se o banco recusar: quem fala a falha é o cron, como nas podas irmãs.
 */
export async function podarMarcasDosEfeitos(admin: SupabaseClient, antes: string): Promise<number> {
  const { data, error } = await admin.from("efeitos_da_entrada").delete().lt("iniciado_em", antes).select("message_id");
  if (semTabela(error)) return 0;
  if (error) throw new Error(`efeitos_da_entrada: ${error.message}`, { cause: error });
  return (data ?? []).length;
}
