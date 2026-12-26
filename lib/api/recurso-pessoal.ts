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

import type { Actor } from "@/lib/api/handlers/types";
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

/**
 * Quem pede é uma chave de integração, pela API REST ou pelo MCP? O agente de IA do próprio CRM também age com
 * token (efêmero), e é reconhecido pelo `agent_id`: para ele nada muda.
 */
export function atorEhChaveDeIntegracao(actor: Actor): boolean {
  if (actor.type === "api_token") return true;
  return actor.type === "ai_agent" && Boolean(actor.api_token_id) && !actor.agent_id;
}

/**
 * O id deste contato pode sair numa resposta a este ator? À chave de integração, só o de quem não é pessoal; sem
 * conseguir conferir, não sai.
 */
export async function podeApontarContato(
  supabase: SupabaseClient,
  ctx: { organization_id: string; actor: Actor },
  contactId: string,
): Promise<boolean> {
  if (!atorEhChaveDeIntegracao(ctx.actor)) return true;
  const { data, error } = await supabase
    .from("contacts")
    .select("is_personal")
    .eq("organization_id", ctx.organization_id)
    .eq("id", contactId)
    .maybeSingle();
  return !error && (data as { is_personal?: boolean } | null)?.is_personal === false;
}

/** Destes contatos, quais são pessoais. Lança se não conseguir conferir: quem pergunta não pode mostrá-los na dúvida. */
export async function contatosPessoais(
  supabase: SupabaseClient,
  organizationId: string,
  contactIds: readonly (string | null)[],
): Promise<Set<string>> {
  const ids = [...new Set(contactIds.filter((id): id is string => id !== null))];
  if (ids.length === 0) return new Set();
  const { data, error } = await supabase
    .from("contacts")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("is_personal", true)
    .in("id", ids);
  if (error) throw new Error(`contatos_pessoais_query_failed: ${error.message}`);
  return new Set((data ?? []).map((c) => String((c as { id: unknown }).id)));
}
