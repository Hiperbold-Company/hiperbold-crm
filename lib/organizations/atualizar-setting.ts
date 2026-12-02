/**
 * Grava UMA chave de `organizations.settings` pelo banco (D-132).
 *
 * `settings` é um jsonb compartilhado por vários escritores. Ler o objeto
 * inteiro, espalhar em memória e regravá-lo inteiro (o que cada um fazia) perde
 * a atualização do outro quando os dois salvam quase juntos: o último apaga, em
 * silêncio, o que o primeiro gravou (a política de MFA, por exemplo). A função
 * `fn_atualizar_setting_da_organizacao` (0936) trava a linha e troca só o
 * caminho pedido, sem nunca devolver o objeto ao Node.
 *
 * Quem chama continua dono do gate de papel e do `organization_id` (vem de
 * fonte confiável, nunca do corpo): isto só substitui o read-modify-write.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type ResultadoDoSetting =
  | { ok: true }
  | { ok: false; motivo: "organizacao_nao_encontrada" | "banco"; detalhe?: string };

/** `valor` nulo remove a chave do caminho. */
export async function atualizarSettingDaOrganizacao(
  admin: SupabaseClient,
  organizationId: string,
  caminho: string[],
  valor: unknown,
): Promise<ResultadoDoSetting> {
  const { data, error } = await admin.rpc("fn_atualizar_setting_da_organizacao", {
    p_org: organizationId,
    p_caminho: caminho,
    p_valor: valor ?? null,
  });
  if (error) return { ok: false, motivo: "banco", detalhe: error.message };
  // 0 linhas = a organização não existe (o PostgREST não dá erro nesse caso).
  if (Number(data ?? 0) < 1) return { ok: false, motivo: "organizacao_nao_encontrada" };
  return { ok: true };
}

/** Um par do lote: o caminho da chave e o valor (nulo remove a chave). */
export interface ParDoSetting {
  caminho: string[];
  valor: unknown;
}

/**
 * Grava VÁRIAS chaves de `organizations.settings` numa gravação só
 * (`fn_atualizar_settings_da_organizacao_em_lote`, 1072): os pares entram
 * todos ou nenhum, com a linha travada. Use quando o formulário salva mais de
 * uma folha de uma vez — chamar `atualizarSettingDaOrganizacao` em laço deixaria
 * metade gravada se uma chamada do meio falhasse.
 */
export async function atualizarSettingsDaOrganizacaoEmLote(
  admin: SupabaseClient,
  organizationId: string,
  pares: ParDoSetting[],
): Promise<ResultadoDoSetting> {
  const { data, error } = await admin.rpc("fn_atualizar_settings_da_organizacao_em_lote", {
    p_org: organizationId,
    // `valor ?? null`: o JSON.stringify do cliente descartaria `undefined`, e a
    // função recusa par sem a chave `valor`.
    p_pares: pares.map((p) => ({ caminho: p.caminho, valor: p.valor ?? null })),
  });
  if (error) return { ok: false, motivo: "banco", detalhe: error.message };
  if (Number(data ?? 0) < 1) return { ok: false, motivo: "organizacao_nao_encontrada" };
  return { ok: true };
}
