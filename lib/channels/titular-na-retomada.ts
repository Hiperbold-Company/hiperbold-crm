/**
 * A MENSAGEM RETOMADA É DE QUEM PEDIU PARA SER APAGADO? (LGPD)
 *
 * A linha do arquivo pode ser de antes da exclusão, e o contato apagado já não tem telefone: a
 * ingestão criaria uma ficha nova com o número e o texto de volta. Só na retomada: ao vivo, quem
 * escreve de novo por conta própria volta a ser cliente.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { encontrarContatoPorTelefone } from "@/lib/channels/contato-por-telefone";
import { canonicalPhoneBR } from "@/lib/channels/phone-variants";
import { FalhaTransitoriaDeIngestao } from "@/lib/waha/falha-transitoria";

/**
 * `true` = não gravar. LANÇA quando o banco não respondeu: na dúvida a linha espera a próxima
 * rodada, e nunca recria a ficha.
 */
export async function mensagemDeTitularApagado(
  admin: SupabaseClient,
  alvo: { organizationId: string; telefone: string | null; lid: string | null; enviadaEm: string },
): Promise<boolean> {
  if (!alvo.telefone && !alvo.lid) return false;
  const { data: apagado, error } = await admin.rpc("fn_titular_apagado_a_pedido" as never, {
    p_org: alvo.organizationId,
    p_telefone: alvo.telefone ? canonicalPhoneBR(alvo.telefone) : null,
    p_lid: alvo.lid,
  } as never);
  if (error || typeof apagado !== "boolean") {
    throw new FalhaTransitoriaDeIngestao("titular_apagado", error ?? { message: "resposta sem booleano" });
  }
  if (!apagado) return false;

  // Voltou a escrever depois da exclusão? A ficha nova existe, e a mensagem é posterior a ela.
  const porTelefone = alvo.telefone ? await encontrarContatoPorTelefone(admin, alvo.organizationId, alvo.telefone) : null;
  let ficha = admin
    .from("contacts")
    .select("created_at")
    .eq("organization_id", alvo.organizationId)
    .eq("is_anonymized", false);
  if (porTelefone) ficha = ficha.eq("id", porTelefone.id);
  else if (alvo.lid) ficha = ficha.eq("wa_lid", alvo.lid);
  else return true;
  const { data, error: erroDaFicha } = await ficha.limit(1).maybeSingle();
  if (erroDaFicha) throw new FalhaTransitoriaDeIngestao("titular_apagado", erroDaFicha);
  const criada = (data as { created_at?: string | null } | null)?.created_at;
  return !criada || Date.parse(criada) > Date.parse(alvo.enviadaEm);
}
