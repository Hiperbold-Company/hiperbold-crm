import type { createAdminClient } from "@/lib/supabase/admin";

/**
 * A ficha em que `contatoId` virou, seguindo `is_merged_into` dentro da mesma empresa.
 *
 * Numa fusão a ficha absorvida fica guardada com os dados dela, e a pessoa é a principal.
 * Ciclo ou destino que não existe na empresa: fica a última ficha válida. Erro de leitura
 * lança: seguir com a absorvida concluiria o pedido com a ficha ativa intacta.
 */
export async function fichaPrincipal(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  contatoId: string,
): Promise<string> {
  let atual = contatoId;
  let candidata: string | null = contatoId;
  const vistas = new Set<string>();
  while (candidata && !vistas.has(candidata)) {
    const id: string = candidata;
    vistas.add(id);
    const { data, error } = await admin
      .from("contacts")
      .select("id, is_merged_into")
      .eq("organization_id", organizationId)
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(`[lgpd] ficha principal: ${error.message}`);
    if (!data) break;
    atual = id;
    candidata = data.is_merged_into;
  }
  return atual;
}
