/**
 * Os passos «criar tarefa» (`internal_task`) que vêm ANTES de um nó no fluxo
 * (#5345) — os únicos que a regra «tarefa criada neste fluxo foi concluída?»
 * pode consultar. Tarefa que só nasce DEPOIS da condição nunca existe quando o
 * fluxo passa por ela, e a regra responderia sempre falso.
 *
 * Um helper só, puro, para a tela e o publish medirem a mesma coisa: o seletor
 * do `ConditionForm` lista o que esta função devolve, e o `validate-publish`
 * recusa a regra cujo nó não está nesta lista.
 *
 * "Antes" = antecessor no grafo (há caminho de arestas do passo até o nó). Com
 * ciclo, um passo que fica depois da condição na mesma volta também a alcança
 * pela volta seguinte, e conta como antecessor — é a tarefa da volta anterior.
 *
 * "Ordem do fluxo" = a ordem em que uma busca em largura a partir do início
 * (nós sem aresta de entrada; o `trigger` primeiro) visita os nós, seguindo as
 * saídas pela prioridade da aresta. `passo` é a posição do nó nessa ordem,
 * contando de 1 e sem contar o início.
 */

export interface NoDoGrafoParaTarefas {
  id: string;
  type: string;
  config?: unknown;
}

export interface ArestaDoGrafoParaTarefas {
  source: string;
  target: string;
  priority?: number;
}

export interface TarefaAnterior {
  /** Id do nó `internal_task` — é o que a regra grava em `key`. */
  id: string;
  /** O título da tarefa como foi escrito no nó (variáveis cruas). Vazio quando não há. */
  titulo: string;
  /** Posição do nó na ordem do fluxo, contando de 1, sem o início. */
  passo: number;
}

function tituloDoNo(config: unknown): string {
  if (config && typeof config === "object" && "titulo" in config) {
    const titulo = (config as { titulo?: unknown }).titulo;
    if (typeof titulo === "string") return titulo.trim();
  }
  return "";
}

/** A ordem do fluxo: busca em largura a partir dos nós sem entrada, saídas por prioridade. */
function ordemDoFluxo(
  nodes: readonly NoDoGrafoParaTarefas[],
  edges: readonly ArestaDoGrafoParaTarefas[],
): Map<string, number> {
  const ids = new Set(nodes.map((n) => n.id));
  const comEntrada = new Set(edges.filter((e) => ids.has(e.source)).map((e) => e.target));
  const inicios = nodes
    .filter((n) => !comEntrada.has(n.id))
    .sort((a, b) => Number(b.type === "trigger") - Number(a.type === "trigger"));
  const saidas = new Map<string, string[]>();
  for (const e of [...edges].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))) {
    if (!ids.has(e.source) || !ids.has(e.target)) continue;
    const lista = saidas.get(e.source) ?? [];
    lista.push(e.target);
    saidas.set(e.source, lista);
  }

  const ordem: string[] = [];
  const visitados = new Set<string>();
  const fila: string[] = [];
  const visitar = (id: string) => {
    if (visitados.has(id)) return;
    visitados.add(id);
    fila.push(id);
  };
  for (const n of inicios) visitar(n.id);
  // Nó que só se alcança por um ciclo sem início próprio ainda entra, no fim.
  for (let i = 0; i < fila.length || visitados.size < nodes.length; i++) {
    if (i >= fila.length) {
      const resto = nodes.find((n) => !visitados.has(n.id));
      if (!resto) break;
      visitar(resto.id);
    }
    const atual = fila[i]!;
    ordem.push(atual);
    for (const prox of saidas.get(atual) ?? []) visitar(prox);
  }

  const tipo = new Map(nodes.map((n) => [n.id, n.type]));
  const posicao = new Map<string, number>();
  let passo = 0;
  for (const id of ordem) {
    if (tipo.get(id) === "trigger") continue;
    passo += 1;
    posicao.set(id, passo);
  }
  return posicao;
}

export function tarefasAnteriores(
  grafo: { nodes: readonly NoDoGrafoParaTarefas[]; edges: readonly ArestaDoGrafoParaTarefas[] },
  nodeId: string,
): TarefaAnterior[] {
  const { nodes, edges } = grafo;
  // Antecessores: subir pelas arestas de entrada a partir do nó.
  const entradas = new Map<string, string[]>();
  for (const e of edges) {
    const lista = entradas.get(e.target) ?? [];
    lista.push(e.source);
    entradas.set(e.target, lista);
  }
  const antecessores = new Set<string>();
  const pilha = [...(entradas.get(nodeId) ?? [])];
  while (pilha.length > 0) {
    const id = pilha.pop()!;
    if (antecessores.has(id)) continue;
    antecessores.add(id);
    pilha.push(...(entradas.get(id) ?? []));
  }

  const posicao = ordemDoFluxo(nodes, edges);
  return nodes
    .filter((n) => n.type === "internal_task" && n.id !== nodeId && antecessores.has(n.id))
    .map((n) => ({ id: n.id, titulo: tituloDoNo(n.config), passo: posicao.get(n.id) ?? 0 }))
    .sort((a, b) => a.passo - b.passo || a.id.localeCompare(b.id));
}

/** `(nodeId) => título` do passo «criar tarefa» com esse id no grafo, ou `null` (não existe ou sem título). */
export function nomeDaTarefaNoGrafo(grafo: {
  nodes: readonly NoDoGrafoParaTarefas[];
}): (nodeId: string) => string | null {
  const titulos = new Map<string, string>();
  for (const n of grafo.nodes) {
    if (n.type === "internal_task") titulos.set(n.id, tituloDoNo(n.config));
  }
  return (nodeId) => {
    const titulo = titulos.get(nodeId);
    return titulo ? titulo : null;
  };
}
