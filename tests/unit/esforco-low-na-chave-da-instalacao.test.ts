/**
 * NA CHAVE DA INSTALAÇÃO, TODA CHAMADA SAI COM ESFORÇO `low` (decisão técnica do dono, 09/12/2026).
 *
 * Parâmetro unificado da OpenRouter (`reasoning: { effort: "low" }`), para qualquer fabricante, e no
 * lugar do `OPENAI_REASONING_EFFORT` (nunca os dois). EXCEÇÃO: o Luna, padrão de todo cliente, segue
 * o knob (low triplica a latência dele). Com a chave PRÓPRIA da empresa nada muda: o
 * knob vale só para `openai/…`, e os outros fabricantes não recebem nada.
 *
 * Mede o corpo que SAI do processo (fetch interceptado), como `openai-esforco-de-raciocinio.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateText, type LanguageModel } from "ai";

import { createDefaultRegistry } from "@/lib/agent-engine/edge/llm/providers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function interceptarSaida(): Array<Record<string, unknown>> {
  const corpos: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: unknown, init?: { body?: unknown }) => {
      corpos.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      throw new Error("PARADA_DE_TESTE");
    }),
  );
  return corpos;
}

async function disparar(model: LanguageModel): Promise<void> {
  await generateText({ model, prompt: "oi", maxRetries: 0 }).catch(() => {});
}

describe("chave da instalação pela OpenRouter", () => {
  it.each([
    ["openai/gpt-6.1-terra"],
    ["anthropic/claude-sonnet-5.5"],
    ["google/gemini-4-neon"],
    ["moonshotai/kimi-k3.1-pro"],
  ])("%s sai com reasoning.effort = low", async (modelo) => {
    const corpos = interceptarSaida();
    await disparar(
      createDefaultRegistry({ openaiReasoningEffort: null })["openrouter"]!("sk-or", modelo, undefined, {
        chaveDaInstalacao: true,
      }),
    );
    expect(corpos[0]?.reasoning).toEqual({ effort: "low" });
  });

  it("o OPENAI_REASONING_EFFORT do servidor não entra junto: vale o low", async () => {
    const corpos = interceptarSaida();
    await disparar(
      createDefaultRegistry({ openaiReasoningEffort: "none" })["openrouter"]!("sk-or", "openai/gpt-6.2-sol", undefined, {
        chaveDaInstalacao: true,
      }),
    );
    expect(corpos[0]?.reasoning).toEqual({ effort: "low" });
  });

  it("Luna, o padrão, NÃO recebe low: segue o knob (none)", async () => {
    const corpos = interceptarSaida();
    await disparar(
      createDefaultRegistry({ openaiReasoningEffort: "none" })["openrouter"]!("sk-or", "openai/gpt-6-luna", undefined, {
        chaveDaInstalacao: true,
      }),
    );
    expect(corpos[0]?.reasoning).toEqual({ effort: "none" });
  });

  it("Luna sem knob: nada é injetado, como antes", async () => {
    const corpos = interceptarSaida();
    await disparar(
      createDefaultRegistry({ openaiReasoningEffort: null })["openrouter"]!("sk-or", "openai/gpt-6-luna", undefined, {
        chaveDaInstalacao: true,
      }),
    );
    expect(corpos[0]?.reasoning).toBeUndefined();
  });
});

describe("chave própria pela OpenRouter: comportamento de sempre", () => {
  it("modelo de outro fabricante não recebe reasoning", async () => {
    const corpos = interceptarSaida();
    await disparar(createDefaultRegistry({ openaiReasoningEffort: "none" })["openrouter"]!("sk-or", "anthropic/claude-sonnet-5.5"));
    expect(corpos[0]?.reasoning).toBeUndefined();
  });

  it("modelo da OpenAI segue o knob (none), não o low", async () => {
    const corpos = interceptarSaida();
    await disparar(
      createDefaultRegistry({ openaiReasoningEffort: "none" })["openrouter"]!("sk-or", "openai/gpt-6-luna", undefined, {
        chaveDaInstalacao: false,
      }),
    );
    expect(corpos[0]?.reasoning).toEqual({ effort: "none" });
  });

  it("sem knob, nada é injetado", async () => {
    const corpos = interceptarSaida();
    await disparar(createDefaultRegistry({ openaiReasoningEffort: null })["openrouter"]!("sk-or", "openai/gpt-6-luna"));
    expect(corpos[0]?.reasoning).toBeUndefined();
  });
});
