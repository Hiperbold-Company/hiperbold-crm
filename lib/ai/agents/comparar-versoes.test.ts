/** O gatilho e o follow-up abertos ajuste por ajuste, com a leitura do motor. */
import { describe, expect, it } from "vitest";

import { conteudoDaPrimeira, mudancasEntre } from "./comparar-versoes";
import { diferencaDeTexto } from "./diferenca-de-texto";
import { nomeDoItem } from "./nomes-da-versao";

const horario = (h: Record<string, unknown>) => ({
  trigger_config: {
    events: ["message"],
    filters: {
      business_hours: { timezone: "America/Sao_Paulo", weekdays: [1, 2, 3, 4, 5], start: "08:00", end: "18:00", ...h },
    },
  },
});
const ajustes = (a: object, b: object) => mudancasEntre(a, b).map((m) => m.ajuste);

describe("mudancasEntre — gatilho", () => {
  it.each([
    ["ignore_groups", false],
    ["ignore_self", false],
    ["keyword_regex", "orçamento"],
    ["include_tags", ["vip"]],
    ["exclude_tags", ["bloqueado"]],
    ["include_pipeline_ids", ["f1"]],
    ["exclude_pipeline_ids", ["f1"]],
  ])("filtro %s", (chave, valor) => {
    expect(ajustes({ trigger_config: { filters: {} } }, { trigger_config: { filters: { [chave]: valor } } })).toEqual([
      `gatilho.${chave}`,
    ]);
  });

  it("áudio, horário, fuso e mensagem fora do horário", () => {
    expect(ajustes({ trigger_config: {} }, { trigger_config: { pausar_em_audio: true } })).toEqual([
      "gatilho.pausar_em_audio",
    ]);
    expect(ajustes(horario({}), horario({ end: "20:00" }))).toEqual(["gatilho.business_hours"]);
    expect(ajustes(horario({}), horario({ timezone: "America/New_York" }))).toEqual(["gatilho.business_hours"]);
    expect(ajustes(horario({}), horario({ notice: "Voltamos amanhã." }))).toEqual(["gatilho.notice"]);
  });

  it("horário invertido sem grade é ignorado pelo motor: passar a valer é mudança", () => {
    const [m] = mudancasEntre(horario({ start: "18:00", end: "08:00" }), horario({}));
    expect(m).toMatchObject({ ajuste: "gatilho.business_hours", antes: null });
    expect(m!.depois).not.toBeNull();
  });

  it("o mesmo horário gravado em grade ou em par não é mudança", () => {
    const dia = { start: "08:00", end: "18:00" };
    const grade = { 1: dia, 2: dia, 3: dia, 4: dia, 5: dia };
    expect(ajustes(horario({}), horario({ horario_por_dia: grade }))).toEqual([]);
  });

  it("chave que ninguém conhece ainda aparece como alterada", () => {
    expect(ajustes({ trigger_config: {} }, { trigger_config: { novidade: 1 } })).toEqual(["gatilho.outros"]);
    expect(ajustes({ trigger_config: {} }, { trigger_config: { filters: { novidade: 1 } } })).toEqual([
      "gatilho.outros",
    ]);
    expect(ajustes(horario({}), horario({ novidade: 1 }))).toEqual(["gatilho.outros"]);
    expect(ajustes({ followup: {} }, { followup: { novidade: 1 } })).toEqual(["followup.outros"]);
  });
});

describe("mudancasEntre — follow-up e listas", () => {
  it.each([
    ["enabled", true],
    ["callback_enabled", false],
    ["flow_pointer_ids", ["fluxo"]],
    ["send_window", { start: "09:00", end: "18:00", weekdays: [1] }],
    ["quando_ha_compromisso", "enviar"],
  ])("%s", (chave, valor) => {
    expect(ajustes({ followup: {} }, { followup: { [chave]: valor } })).toEqual([`followup.${chave}`]);
  });

  it("o que dá no mesmo no atendimento não é mudança", () => {
    expect(ajustes({ followup: {} }, { followup: { enabled: false, callback_enabled: true, flow_pointer_ids: [] } })).toEqual([]);
    expect(ajustes({ tool_ids: ["a", "b"] }, { tool_ids: ["b", "a"] })).toEqual([]);
    expect(ajustes({ trigger_config: null }, { trigger_config: { filters: { include_tags: [] } } })).toEqual([]);
  });
});

it("a primeira publicação mostra o essencial e as listas preenchidas, sem os ajustes de fábrica", () => {
  const vistos = conteudoDaPrimeira({ system_prompt: "Oi", provider: "openrouter", model: "m", tool_ids: ["a"], max_steps: 10 });
  expect(vistos.map((m) => m.ajuste)).toEqual(
    expect.arrayContaining(["system_prompt", "provider", "model", "channel_session_id", "tool_ids"]),
  );
  expect(vistos.map((m) => m.ajuste)).not.toContain("max_steps");
  expect(vistos.map((m) => m.ajuste)).not.toContain("pipeline_ids");
});

describe("nomeDoItem", () => {
  const t = (s: string) => s;
  const nomes = { f1: { nome: "Vendas" }, f2: { nome: "Antigo", arquivado: true } };

  it("nome, arquivado, excluído e leitura que falhou", () => {
    expect(nomeDoItem("pipeline_ids", "f1", { nomes, leituraFalhou: false }, t)).toBe("Vendas");
    expect(nomeDoItem("pipeline_ids", "f2", { nomes, leituraFalhou: false }, t)).toBe("Antigo (arquivado)");
    expect(nomeDoItem("pipeline_ids", "f3", { nomes, leituraFalhou: false }, t)).toBe("item que não existe mais");
    expect(nomeDoItem("pipeline_ids", "f3", { nomes, leituraFalhou: true }, t)).toBe("f3");
    expect(nomeDoItem("tool_ids", "crm_x", { nomes, leituraFalhou: false }, t)).toBe("crm_x");
    expect(nomeDoItem("tool_ids", "mcp_externo:escrita:criar_pedido", { nomes, leituraFalhou: false }, t)).toBe("criar_pedido");
  });
});

describe("diferencaDeTexto", () => {
  it("marca só o trecho trocado e encolhe o que não mudou", () => {
    const linhas = Array.from({ length: 20 }, (_, i) => `linha ${i}`);
    const novas = [...linhas];
    novas[10] = "linha dez";
    const d = diferencaDeTexto(linhas.join("\n"), novas.join("\n"));
    expect(d.filter((l) => l.tipo === "omitidas")).toEqual([
      { tipo: "omitidas", quantas: 8 },
      { tipo: "omitidas", quantas: 7 },
    ]);
    expect(d.find((l) => l.tipo === "saiu")).toMatchObject({ trecho: { antes: "linha ", meio: "10", depois: "" } });
    expect(d.find((l) => l.tipo === "entrou")).toMatchObject({ trecho: { antes: "linha ", meio: "dez", depois: "" } });
  });

  it("os dois textos podem ser remontados a partir da diferença", () => {
    const a = "um\ndois\ntrês\nquatro";
    const b = "zero\num\ntrês\nquatro e meio";
    const d = diferencaDeTexto(a, b);
    const lado = (fora: string) => d.flatMap((l) => (l.tipo === "omitidas" || l.tipo === fora ? [] : [l.texto])).join("\n");
    expect(lado("entrou")).toBe(a);
    expect(lado("saiu")).toBe(b);
  });

  it("prompt no teto, com milhares de linhas trocadas, não trava", () => {
    const a = Array.from({ length: 10_000 }, (_, i) => `${i % 7}`).join("\n");
    const b = Array.from({ length: 10_000 }, (_, i) => `${i % 5}`).join("\n");
    const inicio = performance.now();
    expect(diferencaDeTexto(a, b).length).toBeGreaterThan(0);
    expect(performance.now() - inicio).toBeLessThan(2000);
  });
});
