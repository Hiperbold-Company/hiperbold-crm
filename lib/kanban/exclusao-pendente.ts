import type { BoardData } from "@/lib/kanban/types";

/**
 * Os negócios que ESTA aba mandou excluir e cujo DELETE ainda não voltou.
 *
 * Excluir tira o card do quadro na hora (`useBulkAction`, `onMutate`). Sem esta
 * lista, qualquer leitura do quadro que chegasse antes da resposta — o realtime
 * de outra mudança no funil, a rede de segurança — traria o card de volta, porque
 * o banco ainda não confirmou o DELETE. `useBoard` filtra estes ids de toda
 * leitura enquanto a exclusão está em voo.
 *
 * CONTADOR por id, como em `local-echo.ts`: dois pedidos sobre o mesmo card (o
 * do menu e o da barra) não podem se liberar um ao outro.
 *
 * Memória de processo: recarregar a página zera a lista, e o pior caso é o card
 * aparecer de novo até o DELETE terminar.
 */
const emVoo = new Map<string, number>();

export function marcarExclusaoPendente(ids: readonly string[]): void {
  for (const id of ids) emVoo.set(id, (emVoo.get(id) ?? 0) + 1);
}

export function liberarExclusaoPendente(ids: readonly string[]): void {
  for (const id of ids) {
    const n = (emVoo.get(id) ?? 0) - 1;
    if (n > 0) emVoo.set(id, n);
    else emVoo.delete(id);
  }
}

export function exclusaoPendente(id: string): boolean {
  return emVoo.has(id);
}

/** O quadro sem os cards com exclusão em voo. Devolve o MESMO objeto quando não há nada a tirar. */
export function semExclusoesPendentes<T extends Pick<BoardData, "leads">>(quadro: T): T {
  if (emVoo.size === 0) return quadro;
  const leads = quadro.leads.filter((l) => !emVoo.has(l.id));
  return leads.length === quadro.leads.length ? quadro : { ...quadro, leads };
}
