/**
 * GANHOS E PERDIDOS FORA DO QUADRO, POR PADRÃO (21/12/2026, decisão do dono do
 * produto).
 *
 * O quadro lia o funil INTEIRO, as colunas de fechamento inclusive. Num funil
 * com histórico (FUTURO 2027, da CBEXS: 1.031 negócios, 630 deles em Ganho ou
 * Perdido) isso é 61% da leitura, e cada negócio lido puxa contato, conversas,
 * tarefas e score. Agora a rota do quadro só traz as etapas de fechamento quando
 * pedem (`?incluir_fechados=1`), e o botão "Exibir ganhos e perdidos" da barra de
 * filtros é quem pede.
 *
 * O recorte é por ETAPA (`crm_stages.is_won`/`is_lost`), não por `status`: o que
 * some é a COLUNA, e um negócio aberto que alguém deixou numa etapa de ganho
 * some com ela, como um ganho numa etapa comum continua na coluna dele.
 *
 * Não confundir com `ocultar_encerrados_dias` (#2995, `recorte-de-encerrados.ts`):
 * aquele é POR FUNIL, configurado por quem administra, corta por DATA de
 * encerramento e é aplicado em memória depois da leitura. Este é escolha de
 * QUEM OLHA, guardada no navegador, e tira as colunas inteiras antes de ler.
 */

/** O parâmetro da rota do quadro que traz as colunas de fechamento. */
export const PARAMETRO_INCLUIR_FECHADOS = "incluir_fechados";

/** `?incluir_fechados=1` (ou `true`) traz; ausente ou qualquer outro valor, não. */
export function pedeFechados(valor: string | null): boolean {
  return valor === "1" || valor === "true";
}

/** As etapas de fechamento do funil: as colunas que somem do quadro. */
export function idsDasEtapasDeFechamento(
  etapas: ReadonlyArray<{ id: string; is_won?: boolean | null; is_lost?: boolean | null }>,
): string[] {
  return etapas.filter((e) => e.is_won === true || e.is_lost === true).map((e) => e.id);
}

/** As colunas que o quadro desenha: sem as de fechamento quando estão escondidas. */
export function colunasVisiveis<T extends { is_won?: boolean | null; is_lost?: boolean | null }>(
  etapas: readonly T[],
  fechadosOcultos: boolean,
): T[] {
  if (!fechadosOcultos) return [...etapas];
  return etapas.filter((e) => e.is_won !== true && e.is_lost !== true);
}

/** Onde a escolha mora no navegador: por pessoa e por funil. */
export function chaveDosGanhosEPerdidos(userId: string, pipelineId: string): string {
  return `quadro:ganhos-e-perdidos:${userId}:${pipelineId}`;
}
