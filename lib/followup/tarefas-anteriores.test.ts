import { describe, expect, it } from "vitest";

import { nomeDaTarefaNoGrafo, tarefasAnteriores } from "./tarefas-anteriores";

/**
 * O helper que a tela (seletor da regra «Tarefa criada neste fluxo») e o
 * publish usam para a mesma pergunta: quais passos «criar tarefa» vêm ANTES
 * deste nó, na ordem do fluxo (#5345).
 */
const tarefa = (id: string, titulo = `Tarefa ${id}`) => ({ id, type: "internal_task", config: { titulo } });
const no = (id: string, type: string) => ({ id, type });
const aresta = (source: string, target: string, priority = 0) => ({ source, target, priority });

describe("tarefasAnteriores(grafo, nodeId)", () => {
  it("lista só os passos «criar tarefa» antecessores, na ordem do fluxo", () => {
    const grafo = {
      nodes: [no("c", "condition"), tarefa("t2", "Mandar proposta"), no("ini", "trigger"), tarefa("t1", "Ligar"), tarefa("depois")],
      edges: [aresta("ini", "t1"), aresta("t1", "t2"), aresta("t2", "c"), aresta("c", "depois")],
    };
    expect(tarefasAnteriores(grafo, "c")).toEqual([
      { id: "t1", titulo: "Ligar", passo: 1 },
      { id: "t2", titulo: "Mandar proposta", passo: 2 },
    ]);
  });

  it("passo em outro ramo, que não leva a este nó, não entra", () => {
    const grafo = {
      nodes: [no("ini", "trigger"), no("s", "condition"), tarefa("ramo-a"), tarefa("ramo-b"), no("c", "condition")],
      edges: [aresta("ini", "s"), aresta("s", "ramo-a", 0), aresta("s", "ramo-b", 1), aresta("ramo-a", "c")],
    };
    expect(tarefasAnteriores(grafo, "c").map((t) => t.id)).toEqual(["ramo-a"]);
  });

  it("sem passo antes, devolve vazio", () => {
    const grafo = { nodes: [no("ini", "trigger"), no("c", "condition"), tarefa("t")], edges: [aresta("ini", "c"), aresta("c", "t")] };
    expect(tarefasAnteriores(grafo, "c")).toEqual([]);
  });

  it("com ciclo, o passo depois da condição na mesma volta conta (é a tarefa da volta anterior)", () => {
    const grafo = {
      nodes: [no("ini", "trigger"), no("c", "condition"), tarefa("t"), no("w", "wait")],
      edges: [aresta("ini", "c"), aresta("c", "t"), aresta("t", "w"), aresta("w", "c")],
    };
    expect(tarefasAnteriores(grafo, "c").map((t) => t.id)).toEqual(["t"]);
  });

  it("título vazio ou ausente chega vazio — a tela é que escreve «Tarefa sem título (passo N)»", () => {
    const grafo = {
      nodes: [no("ini", "trigger"), { id: "t", type: "internal_task", config: {} }, no("c", "condition")],
      edges: [aresta("ini", "t"), aresta("t", "c")],
    };
    expect(tarefasAnteriores(grafo, "c")).toEqual([{ id: "t", titulo: "", passo: 1 }]);
  });
});

describe("nomeDaTarefaNoGrafo(grafo)", () => {
  it("devolve o título do passo «criar tarefa» pelo id, e null para o resto", () => {
    const nome = nomeDaTarefaNoGrafo({
      nodes: [no("ini", "trigger"), tarefa("t1", "  Ligar  "), tarefa("t2", ""), no("c", "condition")],
    });
    expect(nome("t1")).toBe("Ligar");
    expect(nome("t2")).toBeNull(); // sem título
    expect(nome("c")).toBeNull(); // não é internal_task
    expect(nome("nao-existe")).toBeNull();
  });
});
