/**
 * Quantos cartões uma coluna do quadro DESENHA (adaptado do oficial #4321).
 *
 * A rota do quadro devolve o funil inteiro, e uma etapa com mais de mil negócios
 * virava mais de mil cartões na tela: num computador com pouca memória, o quadro
 * travava. Cada coluna desenha os primeiros 100 e oferece "Mostrar mais". O
 * contador, os totais, a busca, os filtros e "selecionar todos" continuam sobre a
 * coluna inteira: o corte é só do que é desenhado.
 *
 * O corte é sempre um PREFIXO da lista da coluna (`compararNaEtapa`). É isso que
 * mantém o arraste certo: o índice que o dnd devolve na parte desenhada é o mesmo
 * índice na lista inteira, e o vizinho de baixo de quem cai no fim dela é o
 * primeiro não desenhado (`KanbanBoard.handleDragEnd` lê a lista inteira).
 *
 * O negócio do `?lead=` NÃO aumenta o corte (o oficial aumenta): aqui a ficha é do
 * quadro e abre sem o cartão, e um negócio na posição 900 desenharia 900 cartões.
 */
export const CARTOES_POR_VEZ = 100;

type Cartao = { id: string };

/**
 * O limite depois que a lista da coluna mudou por movimento ou tempo real: cresce
 * só o bastante para que o que já estava na tela não vá parar atrás do botão
 * quando alguém entra acima, e para que o cartão recém-solto no fim da parte
 * desenhada (`soltoId`) apareça. Só olha os que ficaram logo depois do corte: um
 * cartão levado para o fim da etapa não arrasta o limite até lá. Nunca diminui.
 */
export function limiteDepoisDaMudanca(
  antes: readonly Cartao[],
  depois: readonly Cartao[],
  limite: number,
  soltoId: string | null | undefined,
): number {
  if (depois.length <= limite) return limite;
  const naTela = new Set(antes.slice(0, limite).map((c) => c.id));
  if (soltoId) naTela.add(soltoId);
  let n = limite;
  while (n < depois.length && naTela.has(depois[n]!.id)) n += 1;
  return n;
}
