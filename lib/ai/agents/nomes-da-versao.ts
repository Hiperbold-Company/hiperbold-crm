import { lerToolIdRemoto } from "@/lib/mcp/servidor-externo/ids";

import type { Ajuste } from "./comparar-versoes";

/** Os itens que as versões da tela citam, por id. A página do agente os resolve no servidor. */
export interface ItensNomeados {
  nomes: Record<string, { nome: string; arquivado?: boolean }>;
  /** Alguma leitura falhou: o que não tem nome pode existir. */
  leituraFalhou: boolean;
}

/**
 * Os ajustes cujos ids a página busca por inteiro, arquivados inclusive, e que
 * não têm chave estrangeira: sem nome aqui, o item foi excluído. Número e chave
 * de acesso têm chave estrangeira na versão (não somem por baixo dela), e o
 * catálogo de capacidades pode ainda estar chegando: neles, sem nome é o id.
 */
const RESOLVIDOS_POR_INTEIRO = new Set<Ajuste>([
  "pipeline_ids",
  "knowledge_source_ids",
  "gatilho.include_pipeline_ids",
  "gatilho.exclude_pipeline_ids",
  "followup.flow_pointer_ids",
]);

/** O que o cliente escreveu: aparece como foi escrito, sem procurar nome nem tradução. */
const TEXTO_LIVRE = new Set<Ajuste>([
  "handoff_keywords",
  "gatilho.include_tags",
  "gatilho.exclude_tags",
  "gatilho.keyword_regex",
  "gatilho.notice",
]);

export function nomeDoItem(
  ajuste: Ajuste,
  id: string,
  itens: ItensNomeados | undefined,
  t: (texto: string) => string,
): string {
  if (TEXTO_LIVRE.has(ajuste)) return id;
  const item = itens && Object.hasOwn(itens.nomes, id) ? itens.nomes[id] : undefined;
  if (item) return item.arquivado ? `${item.nome} (${t("arquivado")})` : item.nome;
  if (itens && !itens.leituraFalhou && RESOLVIDOS_POR_INTEIRO.has(ajuste)) return t("item que não existe mais");
  // Ferramenta externa que saiu da conexão: o nome está dentro do próprio id.
  return lerToolIdRemoto(id)?.nome ?? id;
}
