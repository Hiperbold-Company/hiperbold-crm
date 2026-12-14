import { generateText } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";

import { comMedidorDeCusto, custoDoUsage, custoMedidoCents, novoMedidorDeCusto } from "./custo-da-openrouter";
import { createDefaultRegistry } from "./providers";

const RESPOSTA_JSON = {
  id: "gen-1",
  object: "chat.completion",
  created: 1,
  model: "anthropic/claude-opus-5.5",
  choices: [{ index: 0, message: { role: "assistant", content: "oi" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0.00123 },
};

function jsonRes(corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), { status: 200, headers: { "content-type": "application/json" } });
}

function sseRes(blocos: unknown[]): Response {
  const texto = blocos.map((b) => `data: ${JSON.stringify(b)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(texto, { status: 200, headers: { "content-type": "text/event-stream" } });
}

describe("custo do usage da OpenRouter", () => {
  it("lê `cost` em dólares; sem `cost` numérico é nulo", () => {
    expect(custoDoUsage({ cost: 0.5 })).toBe(0.5);
    expect(custoDoUsage({ prompt_tokens: 3 })).toBeNull();
    expect(custoDoUsage({ cost: "0.5" })).toBeNull();
    expect(custoDoUsage(null)).toBeNull();
  });

  it("BYOK soma a taxa da OpenRouter e o custo do provedor", () => {
    expect(custoDoUsage({ cost: 0.01, is_byok: true, cost_details: { upstream_inference_cost: 0.2 } })).toBeCloseTo(0.21, 12);
    expect(custoDoUsage({ cost: 0.01, is_byok: false, cost_details: { upstream_inference_cost: 0.2 } })).toBe(0.01);
  });
});

describe("medidor no transporte", () => {
  it("resposta JSON: o SDK recebe o corpo intacto e o medidor soma o custo", async () => {
    const medidor = novoMedidorDeCusto();
    const f = comMedidorDeCusto(async () => jsonRes(RESPOSTA_JSON), medidor);
    const res = await f("https://openrouter.ai/api/v1/chat/completions", { method: "POST", body: "{}" });
    expect(await res.json()).toEqual(RESPOSTA_JSON);
    expect(await custoMedidoCents(medidor)).toBeCloseTo(0.123, 12);
  });

  it("stream SSE: pega o `usage.cost` do bloco final, sem consumir o que o SDK lê", async () => {
    const medidor = novoMedidorDeCusto();
    const f = comMedidorDeCusto(
      async () =>
        sseRes([
          { choices: [{ delta: { content: "o" } }] },
          { choices: [{ delta: { content: "i" } }], usage: { prompt_tokens: 1, completion_tokens: 2, cost: 0.004 } },
        ]),
      medidor,
    );
    const res = await f("https://x", {});
    expect(await res.text()).toContain('"content":"i"');
    expect(await custoMedidoCents(medidor)).toBeCloseTo(0.4, 12);
  });

  it("laço com duas requisições soma as duas; uma sem custo deixa o total nulo (volta à tabela)", async () => {
    const medidor = novoMedidorDeCusto();
    const f = comMedidorDeCusto(async () => jsonRes(RESPOSTA_JSON), medidor);
    await (await f("https://x", {})).json();
    await (await f("https://x", {})).json();
    expect(await custoMedidoCents(medidor)).toBeCloseTo(0.246, 12);

    const parcial = novoMedidorDeCusto();
    let n = 0;
    const g = comMedidorDeCusto(async () => jsonRes(n++ === 0 ? RESPOSTA_JSON : { ...RESPOSTA_JSON, usage: { prompt_tokens: 1 } }), parcial);
    await (await g("https://x", {})).json();
    await (await g("https://x", {})).json();
    expect(await custoMedidoCents(parcial)).toBeNull();
  });

  it("resposta de erro não conta; sem medidor ou sem resposta, nulo", async () => {
    const medidor = novoMedidorDeCusto();
    const f = comMedidorDeCusto(async () => new Response("{}", { status: 500 }), medidor);
    await f("https://x", {});
    expect(await custoMedidoCents(medidor)).toBeNull();
    expect(await custoMedidoCents(null)).toBeNull();
  });
});

describe("fábrica openrouter liga o medidor só na chave da instalação", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function gerar(chaveDaInstalacao: boolean) {
    vi.stubGlobal("fetch", vi.fn(async () => jsonRes(RESPOSTA_JSON)));
    const medidor = novoMedidorDeCusto();
    const model = createDefaultRegistry({ openaiReasoningEffort: null })["openrouter"]!(
      "sk-or",
      "anthropic/claude-opus-5.5",
      undefined,
      { chaveDaInstalacao, medidorDeCusto: medidor },
    );
    const r = await generateText({ model, prompt: "oi", maxRetries: 0 });
    return { texto: r.text, custo: await custoMedidoCents(medidor) };
  }

  it("chave da instalação: o custo da resposta chega ao medidor, e o SDK lê o texto normal", async () => {
    const { texto, custo } = await gerar(true);
    expect(texto).toBe("oi");
    expect(custo).toBeCloseTo(0.123, 12);
  });

  it("chave própria: nada é medido", async () => {
    const { custo } = await gerar(false);
    expect(custo).toBeNull();
  });
});
