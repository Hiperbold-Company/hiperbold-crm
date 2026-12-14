/**
 * A RÉGUA DA CONSULTA OBRIGATÓRIA — a chave por agente (oficial #5727, #4358 saída 3).
 *
 * Módulo PURO de propósito: a tela (`BasesDoAgente.tsx`, client component) e o
 * turno (`lib/agent-engine/agent/inbound-turn.ts`) leem a MESMA chave pela MESMA
 * função. A régua não pode morar em `consulta-obrigatoria.ts` porque aquele
 * arquivo importa `search-knowledge` (embedding/provedor) e levaria o servidor
 * inteiro para o bundle do cliente.
 *
 * ─── O defeito que isto fecha ───────────────────────────────────────────────
 *
 * A busca da base é a ferramenta `search_knowledge`, e quem decide chamá-la é o
 * MODELO, a cada mensagem. Quem marca o material na tela espera que a resposta
 * SAIA do material; quando o modelo acha que sabe, ele responde de memória, e o
 * acervo fica decorativo. Esta é uma chave POR AGENTE que obriga a consulta.
 *
 * ─── Diferença do oficial ───────────────────────────────────────────────────
 *
 * O oficial liga a caixa só no "modo busca" do seu modo de conhecimento. Este
 * fork não tem modo de conhecimento (a busca é o único caminho), e a decisão do
 * dono foi trazer só a caixa, sempre disponível. A condição que sobra é a mesma
 * que monta a ferramenta `search_knowledge` no turno: o agente ter material.
 */

/** O nome da chave em `ai_agents.config` — a tela grava aqui e o turno lê daqui. */
export const CHAVE_DA_CONSULTA_OBRIGATORIA = 'consultar_base_sempre';

/**
 * Lê `ai_agents.config.consultar_base_sempre` com a direção segura: só o literal
 * `true` liga. Config ausente, `"sim"`, `1` ou qualquer outra coisa mantém o
 * comportamento de hoje — a opção não se liga por acidente.
 */
export function lerConsultaObrigatoria(config: unknown): boolean {
  if (config === null || typeof config !== 'object') return false;
  return (config as Record<string, unknown>)[CHAVE_DA_CONSULTA_OBRIGATORIA] === true;
}

/**
 * A decisão do turno: a chave precisa estar ligada E o agente precisa ter
 * material para consultar (a mesma régua que mantém `search_knowledge` no
 * turno: lista de materiais ou o ponteiro legado `activeKbVersionId`).
 */
export function deveConsultarAntesDeResponder(entrada: {
  ligada: boolean;
  knowledgeSourceIds: readonly string[];
  kbVersionId: string | null;
}): boolean {
  if (!entrada.ligada) return false;
  return entrada.knowledgeSourceIds.length > 0 || entrada.kbVersionId !== null;
}
