/**
 * A guarda por endereço do token de integração.
 *
 * Contato marcado como pessoal está fora da operação, e token não o lê nem o altera. Adaptado do oficial (1.177).
 * Toda rota `/api/v1/<recurso>/<id>` da lista abaixo responde 404 ao token quando a linha é de contato
 * pessoal, com a MESMA resposta de linha que não existe na organização: a diferença diria qual ficha é
 * pessoal. Leitura que falha recusa o pedido.
 *
 * Quem chama é `resolveAuthDual`, no ramo do token. A sessão segue como era.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { fail } from "@/lib/api/wrappers";
import { COLUNA_DA_MARCA_POR_TABELA } from "@/lib/supabase/sem-pessoal";

/** `<recurso>` do endereço → a tabela da linha e o texto do 404. */
export const RECURSOS_COM_MARCA_PESSOAL: ReadonlyMap<string, { tabela: string; naoEncontrado: string }> =
  new Map([
    ["contacts", { tabela: "contacts", naoEncontrado: "Contato não encontrado." }],
    ["leads", { tabela: "crm_leads", naoEncontrado: "Negócio não encontrado." }],
    ["conversations", { tabela: "conversations", naoEncontrado: "Conversa não encontrada." }],
  ]);

/**
 * O id na forma canônica, ou `null` se não for uuid. O Postgres aceita uuid sem hífen e entre chaves,
 * e nem toda rota valida o formato antes de consultar: as grafias aceitas lá são reconhecidas aqui.
 */
function uuidCanonico(segmento: string): string | null {
  const hex = segmento.replace(/^\{|\}$/g, "").replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

/** A linha apontada pelo endereço, ou `null` se o endereço não aponta para um recurso da lista. */
export function recursoDoEndereco(
  caminho: string,
): { tabela: string; naoEncontrado: string; id: string } | null {
  let segmentos: string[];
  try {
    // Segmento a segmento: a rota recebe o id decodificado, e `%2F` não separa segmento.
    segmentos = caminho.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null; // Endereço malformado não chega a rota nenhuma.
  }
  if (segmentos[0] !== "api" || segmentos[1] !== "v1") return null;
  const alvo = RECURSOS_COM_MARCA_PESSOAL.get(segmentos[2] ?? "");
  const segmentoDoId = segmentos[3];
  const id = uuidCanonico(segmentoDoId ?? "");
  if (!alvo || !id) return null;
  return { ...alvo, id };
}

/** A recusa do token para este endereço, ou `null` se ele pode seguir. */
export async function recusaDeRecursoPessoal(
  admin: SupabaseClient,
  { caminho, organizationId, requestId }: { caminho: string; organizationId: string; requestId: string },
): Promise<Response | null> {
  const recurso = recursoDoEndereco(caminho);
  if (!recurso) return null;
  const { data, error } = await admin
    .from(recurso.tabela)
    .select("id")
    .eq("organization_id", organizationId)
    .eq("id", recurso.id)
    .eq(COLUNA_DA_MARCA_POR_TABELA.get(recurso.tabela)!, false)
    .maybeSingle();
  if (error) return fail("internal_error", "Não foi possível conferir o recurso.", 500, { requestId });
  if (!data) return fail("not_found", recurso.naoEncontrado, 404, { requestId });
  return null;
}
