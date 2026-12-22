/**
 * PERDIDOS FORA DO QUADRO, POR PADRÃO (decisões do dono do produto: 21/12/2026,
 * esconder Ganho e Perdido; 22/12/2026, deixar o Ganho sempre à vista).
 *
 * O quadro lia o funil INTEIRO. Num funil com histórico (os da CBEXS somam 3.349
 * perdidos e 348 ganhos) a coluna de Perdido é o grosso da leitura, e cada negócio
 * lido puxa contato, conversas, tarefas e score. A rota do quadro só traz as
 * etapas de perda quando pedem (`?incluir_fechados=1`), e o botão "Exibir
 * perdidos" da barra de filtros é quem pede. Ganho é pouco e vem sempre.
 *
 * Os nomes `incluir_fechados` e `ganhos_e_perdidos_ocultos` ficaram da primeira
 * decisão: são contrato entre a tela e a rota, e a chave do navegador guarda a
 * escolha que a pessoa já fez.
 *
 * O recorte é por ETAPA (`crm_stages.is_lost`), não por `status`: o que some é a
 * COLUNA, e um negócio aberto que alguém deixou numa etapa de perda some com ela,
 * como um perdido numa etapa comum continua na coluna dele.
 *
 * Não confundir com `ocultar_encerrados_dias` (#2995, `recorte-de-encerrados.ts`):
 * aquele é POR FUNIL, configurado por quem administra, corta por DATA de
 * encerramento e é aplicado em memória depois da leitura. Este é escolha de
 * QUEM OLHA, guardada no navegador, e tira a coluna inteira antes de ler.
 */

/** O parâmetro da rota do quadro que traz as colunas de perda. */
export const PARAMETRO_INCLUIR_FECHADOS = "incluir_fechados";

/** `?incluir_fechados=1` (ou `true`) traz; ausente ou qualquer outro valor, não. */
export function pedeFechados(valor: string | null): boolean {
  return valor === "1" || valor === "true";
}

/** As etapas de perda do funil: as colunas que somem do quadro. A de ganho nunca some. */
export function idsDasEtapasEscondidas(
  etapas: ReadonlyArray<{ id: string; is_lost?: boolean | null }>,
): string[] {
  return etapas.filter((e) => e.is_lost === true).map((e) => e.id);
}

/** As colunas que o quadro desenha: sem as de perda quando estão escondidas. */
export function colunasVisiveis<T extends { is_lost?: boolean | null }>(
  etapas: readonly T[],
  fechadosOcultos: boolean,
): T[] {
  if (!fechadosOcultos) return [...etapas];
  return etapas.filter((e) => e.is_lost !== true);
}

/** Onde a escolha mora no navegador: por pessoa e por funil. */
export function chaveDosGanhosEPerdidos(userId: string, pipelineId: string): string {
  return `quadro:ganhos-e-perdidos:${userId}:${pipelineId}`;
}
