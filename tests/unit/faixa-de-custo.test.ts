import { describe, expect, it } from "vitest";

import {
  FAIXAS,
  IDS_COM_FAIXA,
  MODELOS_COM_FAIXA,
  MODELO_RECOMENDADO,
  ehModeloRecomendado,
  faixaDoModelo,
  idsSemFaixaDeCusto,
} from "@/lib/ai/faixa-de-custo";
import { precoDoModelo } from "@/lib/agent-engine/edge/llm/pricing";

describe("faixa de custo dos modelos da chave da instalação", () => {
  it("os 14 modelos do dono, na ordem, com Luna primeiro e recomendado", () => {
    expect(MODELOS_COM_FAIXA).toHaveLength(14);
    expect(IDS_COM_FAIXA[0]).toBe("openai/gpt-6-luna");
    expect(MODELO_RECOMENDADO).toBe("openai/gpt-6-luna");
    const porFaixa = (f: string) => MODELOS_COM_FAIXA.filter((m) => m.faixa === f).map((m) => m.id);
    expect(porFaixa("baixo")).toEqual([
      "openai/gpt-6-luna",
      "google/gemini-2.5-flash-lite",
      "anthropic/claude-haiku-5.5",
      "z-ai/glm-5.3-flash",
    ]);
    expect(porFaixa("medio")).toEqual([
      "openai/gpt-6.1-terra",
      "google/gemini-3.8-flash",
      "z-ai/glm-5.4",
      "qwen/qwen4-max",
    ]);
    expect(porFaixa("alto")).toEqual([
      "openai/gpt-6.2-sol",
      "anthropic/claude-sonnet-5.5",
      "google/gemini-4-hydrogen",
      "moonshotai/kimi-k3.1-pro",
    ]);
    expect(porFaixa("muito_alto")).toEqual(["google/gemini-4-neon", "anthropic/claude-opus-5.5"]);
  });

  it("rótulo e tom por faixa", () => {
    expect(FAIXAS.baixo).toEqual({ rotulo: "Custo baixo", tom: "success" });
    expect(FAIXAS.medio).toEqual({ rotulo: "Custo médio", tom: "info" });
    expect(FAIXAS.alto).toEqual({ rotulo: "Custo alto", tom: "warning" });
    expect(FAIXAS.muito_alto).toEqual({ rotulo: "Custo muito alto", tom: "destructive" });
  });

  it("aceita o nome puro e ignora caixa; fabricante diferente não casa", () => {
    expect(faixaDoModelo("GPT-6.1-Terra")).toBe("medio");
    expect(faixaDoModelo(" Anthropic/Claude-Opus-5.5 ")).toBe("muito_alto");
    expect(faixaDoModelo("openai/claude-opus-5.5")).toBeNull();
    expect(ehModeloRecomendado("gpt-6-luna")).toBe(true);
    expect(ehModeloRecomendado("openai/gpt-6.1-terra")).toBe(false);
  });

  it("fora do mapa: sem faixa", () => {
    expect(faixaDoModelo("openai/text-embedding-3-small")).toBeNull();
    expect(faixaDoModelo(null)).toBeNull();
    expect(faixaDoModelo("")).toBeNull();
  });

  it("idsSemFaixaDeCusto aponta o que o admin listou sem faixa (o * não conta)", () => {
    expect(idsSemFaixaDeCusto(["openai/gpt-6-luna", "*", "anthropic/claude-opus-4.1"])).toEqual([
      "anthropic/claude-opus-4.1",
    ]);
  });

  it("os 14 têm preço no motor pelo id da OpenRouter (o custo em dólar da linha de llm_calls)", () => {
    for (const m of MODELOS_COM_FAIXA) {
      expect(precoDoModelo(m.id), m.id).toBeDefined();
    }
    // Onde o preço da OpenRouter difere da tabela direta do fabricante, vale o da OpenRouter.
    expect(precoDoModelo("google/gemini-3.8-flash")?.input).toBe(0.825);
    expect(precoDoModelo("anthropic/claude-opus-5.5")?.output).toBe(20);
  });
});
