/**
 * "Onde é usada": os NOMES dos agentes e dos recursos que usam cada chave.
 *
 * Diferente de `uso.ts` (que conta TODA versão, porque é a FK que trava a
 * exclusão), aqui só entra o que está em uso AGORA: a versão publicada de agente
 * não arquivado (`ai_agents.published_version_id`) e o vínculo de propósito
 * ligado (`ai_purpose_bindings.is_enabled`). Função pura: quem consulta o banco
 * filtra `organization_id` da sessão.
 */
import { PONTO_POR_ID } from "@/lib/ai/pontos/registro";

export interface AgenteComPublicada {
  name: string;
  archived_at: string | null;
  published_version_id: string | null;
}

export interface VersaoDaChave {
  id: string;
  credential_id: string | null;
}

export interface VinculoDePonto {
  purpose: string;
  credential_id: string | null;
  is_enabled: boolean;
}

export interface OndeUsada {
  agentes: string[];
  recursos: string[];
}

export function rotuloDoPropositoDoVinculo(purpose: string): string {
  return PONTO_POR_ID.get(purpose)?.rotulo ?? purpose;
}

export function montarOndeUsada(
  agentes: readonly (AgenteComPublicada & { id?: string })[],
  versoes: readonly VersaoDaChave[],
  vinculos: readonly VinculoDePonto[],
): Record<string, OndeUsada> {
  const porVersao = new Map(versoes.map((v) => [v.id, v.credential_id]));
  const saida: Record<string, OndeUsada> = {};
  const de = (credId: string): OndeUsada => (saida[credId] ??= { agentes: [], recursos: [] });

  for (const a of agentes) {
    if (a.archived_at !== null || !a.published_version_id) continue;
    const credId = porVersao.get(a.published_version_id);
    if (!credId) continue;
    const lista = de(credId).agentes;
    if (!lista.includes(a.name)) lista.push(a.name);
  }
  for (const v of vinculos) {
    if (!v.is_enabled || !v.credential_id) continue;
    const lista = de(v.credential_id).recursos;
    const rotulo = rotuloDoPropositoDoVinculo(v.purpose);
    if (!lista.includes(rotulo)) lista.push(rotulo);
  }
  for (const o of Object.values(saida)) {
    o.agentes.sort((x, y) => x.localeCompare(y));
    o.recursos.sort((x, y) => x.localeCompare(y));
  }
  return saida;
}

// Cliente mínimo: só o que a consulta usa (facilita o teste, aceita o do Supabase).
interface ConsultaEncadeavel extends PromiseLike<{ data: unknown[] | null; error?: { message: string } | null }> {
  eq(coluna: string, valor: unknown): ConsultaEncadeavel;
  not(coluna: string, op: string, valor: null): ConsultaEncadeavel;
  in(coluna: string, valores: readonly string[]): ConsultaEncadeavel;
}
export interface ClienteDeConsulta {
  from(tabela: string): { select(colunas: string): ConsultaEncadeavel };
}

/**
 * Lê o que a tela precisa e monta o mapa. `orgId` vem da sessão; as três
 * consultas filtram `organization_id` (quem chamar com cliente admin também).
 */
export async function carregarOndeUsada(
  client: ClienteDeConsulta,
  orgId: string,
  idsDasChaves: readonly string[],
): Promise<Record<string, OndeUsada> | null> {
  if (idsDasChaves.length === 0) return {};
  const [agentes, versoes, vinculos] = await Promise.all([
    client
      .from("ai_agents")
      .select("name, archived_at, published_version_id")
      .eq("organization_id", orgId)
      .not("published_version_id", "is", null),
    client
      .from("ai_agent_versions")
      .select("id, credential_id")
      .eq("organization_id", orgId)
      .in("credential_id", idsDasChaves),
    client
      .from("ai_purpose_bindings")
      .select("purpose, credential_id, is_enabled")
      .eq("organization_id", orgId)
      .eq("is_enabled", true)
      .in("credential_id", idsDasChaves),
  ]);
  // Leitura incompleta não vira "Não usada": quem chama cai na contagem de versões.
  if (agentes.error || versoes.error || vinculos.error) return null;
  return montarOndeUsada(
    (agentes.data ?? []) as AgenteComPublicada[],
    (versoes.data ?? []) as VersaoDaChave[],
    (vinculos.data ?? []) as VinculoDePonto[],
  );
}
