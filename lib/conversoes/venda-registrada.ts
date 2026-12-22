/**
 * A venda registrada no negócio (`crm_lead_vendas`, 1305) como compra da Meta (1311).
 *
 * Uma linha por venda no livro-razão, com a chave `Venda:<id>`. O valor sai do BANCO, sob o lock do
 * negócio: é o que impede o Ganho e a venda de contarem o mesmo dinheiro.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

const PADRAO = /^Venda:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function ehEventoDeVenda(nome: unknown): nome is `Venda:${string}` {
  return typeof nome === "string" && PADRAO.test(nome);
}

export interface VendaRegistrada {
  valorCentavos: number;
  ocorridaEm: Date;
}

/** `null` = excluída. LANÇA quando a leitura falha: erro não pode passar por exclusão. */
export async function lerVenda(
  admin: SupabaseClient,
  organizationId: string,
  leadId: string,
  vendaId: string,
): Promise<VendaRegistrada | null> {
  const { data, error } = await admin
    .from("crm_lead_vendas")
    .select("valor_cents, vendida_em, created_at")
    .eq("organization_id", organizationId)
    .eq("lead_id", leadId)
    .eq("id", vendaId)
    .maybeSingle();
  if (error) throw new Error("Não foi possível ler a venda registrada.");
  if (!data) return null;
  const v = data as { valor_cents: number; vendida_em: string; created_at: string };
  // `vendida_em` é o meio-dia do dia da venda. A de hoje, registrada de manhã, cairia no futuro, e a
  // Meta recusa: vale o instante do registro.
  const instante = Math.min(Date.parse(v.vendida_em), Date.parse(v.created_at));
  return { valorCentavos: Number(v.valor_cents), ocorridaEm: new Date(instante) };
}

/** Quanto falta enviar à Meta: do Ganho (`vendaId` nulo) ou de uma venda. LANÇA quando o banco falha. */
export async function valorAEnviar(
  admin: SupabaseClient,
  organizationId: string,
  leadId: string,
  vendaId: string | null,
): Promise<{ valorCentavos: number | null; aguardar: boolean; cobertoPorVendas: boolean }> {
  const { data, error } = await admin.rpc("fn_valor_a_enviar_da_compra", {
    p_org: organizationId,
    p_lead: leadId,
    ...(vendaId ? { p_venda: vendaId } : {}),
  });
  const r = data as { valor_cents?: number | null; aguardar?: boolean; coberto_por_vendas?: boolean } | null;
  if (error || !r || typeof r !== "object" || r.valor_cents === undefined)
    throw new Error("Não foi possível calcular o valor a enviar.");
  return {
    valorCentavos: r.valor_cents === null ? null : Number(r.valor_cents),
    aguardar: r.aguardar === true,
    cobertoPorVendas: r.coberto_por_vendas === true,
  };
}
