import { describe, expect, it } from "vitest";

import { desvioAntesDoEnvio } from "./condicao-antes-do-envio";
import { statusDasTarefasPorNo } from "./engine";
import { conditionCheckSchema, type FlowGraph } from "./graph-schema";
import { MENSAGEM_TAREFA_DO_FLUXO_AUSENTE_ENVIA_NO_NAO, validateFlowForPublish } from "./validate-publish";
import { evaluateCondition, type LeadFacts } from "./node-handlers";

/**
 * #5345 — «a tarefa criada neste fluxo foi concluída?» (porte do oficial, 9618).
 *
 * O nó `internal_task` cria a tarefa de ligar e o fluxo não tinha como saber se
 * ela foi feita: a mensagem do dia 6 saía mesmo para quem já tinha sido
 * atendido por telefone. A condição responde SIM/NÃO sobre a tarefa que ESTE
 * fluxo criou, pelo vínculo gravado em `crm_tasks.followup_enrollment_id` (FK
 * para a execução) e `crm_tasks.followup_node_id` (o nó do grafo).
 *
 * Os estados que o produto precisa distinguir:
 *
 *   - sem tarefa (nunca criada ou APAGADA) → FALSO nos dois sentidos;
 *   - pendente ou CANCELADA → "sim" FALSO, "não" VERDADEIRO;
 *   - concluída → "sim" VERDADEIRO, "não" FALSO.
 */
const NO = "ligar-dia-3";
const AGORA = new Date("2026-11-28T12:00:00.000Z");

function fatos(tarefas: Record<string, string> | null): LeadFacts {
  return { lead_stage: null, tags: [], steps_taken: 3, last_outcome: null, tarefas_do_fluxo: tarefas };
}

function regra(value: "sim" | "nao", key = NO) {
  return {
    combinator: "and" as const,
    checks: [{ field: "task_status" as const, op: "eq" as const, value, key }],
  };
}

describe("condição «a tarefa criada neste fluxo foi concluída» (#5345)", () => {
  it("sem tarefa (nunca criada ou apagada) não passa em nenhum dos dois sentidos", () => {
    expect(evaluateCondition(regra("sim"), fatos({}), AGORA)).toBe(false);
    expect(evaluateCondition(regra("nao"), fatos({}), AGORA)).toBe(false);
    // Nem quando a leitura não aconteceu: não medido não decide.
    expect(evaluateCondition(regra("nao"), fatos(null), AGORA)).toBe(false);
  });

  it("pendente: a ligação ainda não aconteceu, então «não foi concluída» vale", () => {
    expect(evaluateCondition(regra("sim"), fatos({ [NO]: "pending" }), AGORA)).toBe(false);
    expect(evaluateCondition(regra("nao"), fatos({ [NO]: "pending" }), AGORA)).toBe(true);
  });

  it("cancelada conta como «não foi concluída»", () => {
    expect(evaluateCondition(regra("sim"), fatos({ [NO]: "cancelled" }), AGORA)).toBe(false);
    expect(evaluateCondition(regra("nao"), fatos({ [NO]: "cancelled" }), AGORA)).toBe(true);
  });

  it("concluída: a mensagem do dia 6 não sai", () => {
    expect(evaluateCondition(regra("sim"), fatos({ [NO]: "done" }), AGORA)).toBe(true);
    expect(evaluateCondition(regra("nao"), fatos({ [NO]: "done" }), AGORA)).toBe(false);
  });

  it("o status é POR NÓ: tarefa de outro nó do mesmo fluxo não responde por esta", () => {
    expect(evaluateCondition(regra("sim"), fatos({ outro: "done" }), AGORA)).toBe(false);
    expect(evaluateCondition(regra("nao", "nao-existe"), fatos({ outro: "done" }), AGORA)).toBe(false);
  });

  it("id de nó com nome de propriedade herdada (`constructor`, `__proto__`) não acha o protótipo", () => {
    // Mapa vazio: antes, `{}["constructor"]` devolvia a função `Object`, e «não foi concluída» dava VERDADEIRO.
    for (const id of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(evaluateCondition(regra("sim", id), fatos({}), AGORA)).toBe(false);
      expect(evaluateCondition(regra("nao", id), fatos({}), AGORA)).toBe(false);
    }
    // Chave PRÓPRIA com esse nome continua valendo.
    const proprio = JSON.parse('{"constructor":"done"}') as Record<string, string>;
    expect(evaluateCondition(regra("sim", "constructor"), fatos(proprio), AGORA)).toBe(true);
    expect(evaluateCondition(regra("nao", "constructor"), fatos(proprio), AGORA)).toBe(false);
  });

  it("o catálogo aceita a condição com nó e sim/não e recusa operador que não é igualdade", () => {
    const ok = { field: "task_status", op: "eq", value: "sim", key: NO };
    expect(conditionCheckSchema.safeParse(ok).success).toBe(true);
    expect(conditionCheckSchema.safeParse({ ...ok, op: "contains" }).success).toBe(false);
    expect(conditionCheckSchema.safeParse({ ...ok, op: "neq" }).success).toBe(false);
  });

  it("com ciclo, o mesmo nó criou duas tarefas: vale a mais RECENTE, qualquer que seja a ordem das linhas", () => {
    const antiga = { followup_node_id: NO, status: "done", created_at: "2026-11-20T10:00:00.000Z" };
    const nova = { followup_node_id: NO, status: "pending", created_at: "2026-11-27T10:00:00.000Z" };
    expect(statusDasTarefasPorNo([antiga, nova])).toEqual({ [NO]: "pending" });
    expect(statusDasTarefasPorNo([nova, antiga])).toEqual({ [NO]: "pending" });
    expect(evaluateCondition(regra("nao"), fatos(statusDasTarefasPorNo([nova, antiga])), AGORA)).toBe(true);
  });

  it("linha sem nó (vínculo perdido) não entra no mapa", () => {
    expect(statusDasTarefasPorNo([{ followup_node_id: null, status: "done", created_at: new Date(AGORA) }])).toEqual({});
  });
});

const pos = { x: 0, y: 0 };
const TAREFA = {
  id: NO,
  type: "internal_task" as const,
  label: "Ligar",
  position: pos,
  config: { titulo: "Ligar para o cliente", vence_em_dias: 1, atribuir_a: "dono_do_lead" as const, prioridade: "medium" as const },
};

describe("o publish da regra de tarefa aponta para um passo «Criar tarefa» ANTES da condição (#5401)", () => {
  function grafo(key: string, value = "nao", tarefaDepois = false): FlowGraph {
    return {
      nodes: [
        { id: "t", type: "trigger", label: "t", position: pos, config: {} },
        TAREFA,
        {
          id: "c",
          type: "condition",
          label: "c",
          position: pos,
          config: { combinator: "and", checks: [{ field: "task_status", op: "eq", value, key }] },
        },
        { id: "fim-sim", type: "end", label: "fim", position: pos, config: { outcome: "converted" } },
        { id: "fim-nao", type: "end", label: "fim", position: pos, config: { outcome: "exhausted" } },
      ],
      edges: tarefaDepois
        ? [
            { id: "e1", source: "t", target: "c", priority: 0, condition: { type: "always" } },
            { id: "e3", source: "c", target: NO, priority: 0, condition: { type: "cond_result", value: true } },
            { id: "e5", source: NO, target: "fim-sim", priority: 0, condition: { type: "always" } },
            { id: "e4", source: "c", target: "fim-nao", priority: 1, condition: { type: "cond_result", value: false } },
          ]
        : [
            { id: "e1", source: "t", target: NO, priority: 0, condition: { type: "always" } },
            { id: "e2", source: NO, target: "c", priority: 0, condition: { type: "always" } },
            { id: "e3", source: "c", target: "fim-sim", priority: 0, condition: { type: "cond_result", value: true } },
            { id: "e4", source: "c", target: "fim-nao", priority: 1, condition: { type: "cond_result", value: false } },
          ],
    } as FlowGraph;
  }
  const errosDaRegra = (g: FlowGraph) => {
    const r = validateFlowForPublish(g);
    return r.ok ? [] : r.errors.filter((e) => e.node_id === "c").map((e) => e.message);
  };

  it("passo anterior + «não» publica", () => {
    expect(errosDaRegra(grafo(NO))).toEqual([]);
  });

  it("sem nó escolhido, recusa dizendo o que escolher", () => {
    expect(errosDaRegra(grafo(""))).toEqual(["Regra 1: escolha qual tarefa do fluxo esta regra consulta."]);
  });

  it("nó que não está no grafo (apagado) recusa em vez de publicar uma regra sempre falsa", () => {
    const erros = errosDaRegra(grafo("apagado"));
    expect(erros).toHaveLength(1);
    expect(erros[0]).toMatch(/não é mais um passo «Criar tarefa» antes desta condição/);
  });

  it("passo «Criar tarefa» que só roda DEPOIS da condição também recusa", () => {
    const erros = errosDaRegra(grafo(NO, "nao", true));
    expect(erros).toHaveLength(1);
    expect(erros[0]).toMatch(/movida para depois/);
  });

  it("resposta fora de sim/não recusa uma vez só", () => {
    expect(errosDaRegra(grafo(NO, ""))).toHaveLength(1);
  });
});

describe("a regra de tarefa é reavaliada no instante do envio (#5345)", () => {
  // trigger → tarefa → condição(«não foi concluída») —sim→ espera → envio
  const nodes = [
    { id: "t", type: "trigger", label: "t", position: pos, config: {} },
    TAREFA,
    {
      id: "c",
      type: "condition",
      label: "c",
      position: pos,
      config: { combinator: "and", checks: [{ field: "task_status", op: "eq", value: "nao", key: NO }] },
    },
    { id: "w", type: "wait", label: "w", position: pos, config: { mode: "fixed", hours: 72 } },
    { id: "act-1", type: "action", label: "a", position: pos, config: {} },
    { id: "fim", type: "end", label: "fim", position: pos, config: { outcome: "exhausted" } },
  ] as unknown as FlowGraph["nodes"];
  const edges = [
    { id: "e1", source: "t", target: NO, priority: 0, condition: { type: "always" } },
    { id: "e2", source: NO, target: "c", priority: 0, condition: { type: "always" } },
    { id: "e3", source: "c", target: "w", priority: 0, condition: { type: "cond_result", value: true } },
    { id: "e4", source: "c", target: "fim", priority: 1, condition: { type: "cond_result", value: false } },
    { id: "e5", source: "w", target: "act-1", priority: 0, condition: { type: "always" } },
  ] as FlowGraph["edges"];

  it("a tarefa ainda aberta deixa o envio sair; concluída na espera, o envio é desviado", () => {
    expect(desvioAntesDoEnvio(nodes, edges, "act-1", fatos({ [NO]: "pending" }), AGORA)).toBeNull();
    expect(desvioAntesDoEnvio(nodes, edges, "act-1", fatos({ [NO]: "done" }), AGORA)).not.toBeNull();
  });
});

describe("o publish AVISA quando «foi concluída» tem a saída «Não» levando a um envio (#5345)", () => {
  // Sem tarefa (negócio sem responsável, tarefa apagada) a regra é FALSO, e FALSO segue o «Não».
  type Opcoes = { value?: "sim" | "nao"; naoVai?: "act" | "w" | "fim" | null; perCheck?: boolean; soAlways?: boolean };
  function grafo({ value = "sim", naoVai = "act", perCheck = false, soAlways = false }: Opcoes): FlowGraph {
    const check = perCheck
      ? { id: "r1", field: "task_status", op: "eq", value, key: NO }
      : { field: "task_status", op: "eq", value, key: NO };
    const edges: FlowGraph["edges"] = [
      { id: "e1", source: "t", target: NO, priority: 0, condition: { type: "always" } },
      { id: "e2", source: NO, target: "c", priority: 0, condition: { type: "always" } },
      { id: "e6", source: "w", target: "act", priority: 0, condition: { type: "always" } },
      { id: "e7", source: "act", target: "fim", priority: 0, condition: { type: "always" } },
    ];
    if (perCheck) {
      edges.push({ id: "e3", source: "c", target: "fim", priority: 0, condition: { type: "branch", branch_id: "r1" } });
      edges.push({ id: "e4", source: "c", target: "act", priority: 1, condition: { type: "always" } });
    } else if (soAlways) {
      edges.push({ id: "e3", source: "c", target: "fim", priority: 0, condition: { type: "cond_result", value: true } });
      edges.push({ id: "e4", source: "c", target: "act", priority: 1, condition: { type: "always" } });
    } else {
      edges.push({ id: "e3", source: "c", target: "fim", priority: 0, condition: { type: "cond_result", value: true } });
      if (naoVai) {
        edges.push({ id: "e4", source: "c", target: naoVai, priority: 1, condition: { type: "cond_result", value: false } });
      }
    }
    return {
      nodes: [
        { id: "t", type: "trigger", label: "t", position: pos, config: {} },
        TAREFA,
        {
          id: "c",
          type: "condition",
          label: "c",
          position: pos,
          config: perCheck
            ? { combinator: "and", branching: "per_check", checks: [check] }
            : { combinator: "and", checks: [check] },
        },
        { id: "w", type: "wait", label: "w", position: pos, config: { mode: "fixed", hours: 72 } },
        { id: "act", type: "action", label: "a", position: pos, config: { mode: "text", text: "Oi" } },
        { id: "fim", type: "end", label: "fim", position: pos, config: { outcome: "exhausted" } },
      ],
      edges,
    } as unknown as FlowGraph;
  }
  const avisos = (g: FlowGraph) => {
    const r = validateFlowForPublish(g);
    return (r.warnings ?? []).filter((w) => w.code === "tarefa_do_fluxo_ausente_envia_no_nao");
  };

  it("«foi concluída» → Não: Enviar rende UM aviso, com a frase fixa", () => {
    const lista = avisos(grafo({}));
    expect(lista).toHaveLength(1);
    expect(lista[0]!.message).toBe(MENSAGEM_TAREFA_DO_FLUXO_AUSENTE_ENVIA_NO_NAO);
    expect(lista[0]!.message).toMatch(/negócio sem responsável/);
  });

  it("o aviso atravessa a Espera entre o «Não» e o envio", () => {
    expect(avisos(grafo({ naoVai: "w" }))).toHaveLength(1);
  });

  it("sem saída «Não» ligada, a queda na saída de escape (`always`) que leva ao envio também avisa", () => {
    expect(avisos(grafo({ soAlways: true }))).toHaveLength(1);
  });

  it("«Não» que leva ao fim, ou sem saída nenhuma, não avisa", () => {
    expect(avisos(grafo({ naoVai: "fim" }))).toEqual([]);
    expect(avisos(grafo({ naoVai: null }))).toEqual([]);
  });

  it("«não foi concluída» não avisa: sem tarefa a regra é FALSO e o envio fica no «Sim»", () => {
    expect(avisos(grafo({ value: "nao" }))).toEqual([]);
  });

  it("o aviso não reprova a publicação", () => {
    const r = validateFlowForPublish(grafo({}));
    if (!r.ok) expect(r.errors.filter((e) => e.node_id === "c")).toEqual([]);
  });

  it("modo «uma saída por regra» fica fora do aviso (não há saída «Não»)", () => {
    expect(avisos(grafo({ perCheck: true }))).toEqual([]);
  });
});
