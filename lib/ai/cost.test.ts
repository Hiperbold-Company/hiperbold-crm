/**
 * D-050 (`hiperbold/DEBITO.md`, decisão do Filipe em 23/09/2026): `computeCost`
 * passou a devolver `null` (nunca 0) quando não sabe o preço, e a delegar a
 * consulta ao catálogo `ai_models` para `precoDoCatalogoOuNull`
 * (`lib/ai/runtime/cost.ts`), a mesma leitura cacheada usada em
 * `lib/agent-engine/edge/llm/pricing.ts`. `ai_pricing` (a tabela legada
 * escrita à mão) continua tendo prioridade, este arquivo prova que isso não
 * mudou, e que o caminho novo (catálogo) cobre o que `ai_pricing` não conhece.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface LinhaAiPricing {
  model: string;
  prompt_cents_per_million_tokens: number | null;
  completion_cents_per_million_tokens: number | null;
  embedding_cents_per_million_tokens: number | null;
}

interface LinhaAiModels {
  provider: string;
  model_id: string;
  input_price_per_million_cents: number | null;
  output_price_per_million_cents: number | null;
}

let aiPricingLinhas: LinhaAiPricing[] = [];
let aiModelsLinhas: LinhaAiModels[] = [];
let aiModelsDeveFalhar = false;

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      if (tabela === "ai_pricing") {
        return {
          select: () => ({
            is: async () => ({ data: aiPricingLinhas, error: null }),
          }),
        };
      }
      if (tabela === "ai_models") {
        return {
          select: async () => {
            if (aiModelsDeveFalhar) return { data: null, error: { message: "conexão com o catálogo recusada" } };
            return { data: aiModelsLinhas, error: null };
          },
        };
      }
      throw new Error(`tabela inesperada no mock de cost.test.ts: ${tabela}`);
    },
  }),
}));

import { _resetRuntimeCostCacheForTests } from "@/lib/ai/runtime/cost";

import { _resetPricingCacheForTests, computeCost } from "./cost";

beforeEach(() => {
  aiPricingLinhas = [];
  aiModelsLinhas = [];
  aiModelsDeveFalhar = false;
  _resetPricingCacheForTests();
  _resetRuntimeCostCacheForTests();
});

describe("computeCost, ai_pricing continua com prioridade (comportamento de hoje, inalterado)", () => {
  it("modelo com linha em ai_pricing usa a tarifa de lá, mesmo existindo no catálogo", async () => {
    aiPricingLinhas = [
      {
        model: "gpt-4o-mini",
        prompt_cents_per_million_tokens: 15,
        completion_cents_per_million_tokens: 60,
        embedding_cents_per_million_tokens: null,
      },
    ];
    aiModelsLinhas = [
      { provider: "openai", model_id: "gpt-4o-mini", input_price_per_million_cents: 999, output_price_per_million_cents: 999 },
    ];
    const cents = await computeCost({ model: "gpt-4o-mini", promptTokens: 1000, completionTokens: 200 });
    // (1000*15 + 200*60)/1e6 = 0,027 centavo, FRACIONADO (upstream: o
    // arredondamento para cima gravava 100× o real). Se tivesse usado o
    // catálogo (999/999), o resultado seria muito maior; a igualdade prova a prioridade.
    expect(cents).toBeCloseTo(0.027, 10);
  });
});

describe("computeCost, Luna (fora de ai_pricing) ganha custo pelo catálogo", () => {
  it("resolve pelo catálogo quando ai_pricing não conhece o modelo", async () => {
    aiModelsLinhas = [
      { provider: "openai", model_id: "gpt-5.6-luna", input_price_per_million_cents: 20, output_price_per_million_cents: 120 },
    ];
    const cents = await computeCost({ model: "gpt-5.6-luna", promptTokens: 1000, completionTokens: 200 });
    // (1000*20 + 200*120)/1e6 = 0,044 centavo, fracionado.
    expect(cents).toBeCloseTo(0.044, 10);
  });

  it("também resolve quando o id chega com o prefixo do provedor colado", async () => {
    aiModelsLinhas = [
      { provider: "openai", model_id: "gpt-5.6-luna", input_price_per_million_cents: 20, output_price_per_million_cents: 120 },
    ];
    const cents = await computeCost({ model: "openai/gpt-5.6-luna", promptTokens: 1000, completionTokens: 200 });
    expect(cents).toBeCloseTo(0.044, 10);
  });
});

describe("computeCost, preço desconhecido é null, NUNCA zero (D-050)", () => {
  it("modelo fora de ai_pricing e fora do catálogo devolve null", async () => {
    const cents = await computeCost({ model: "modelo-que-nao-existe-em-lugar-nenhum", promptTokens: 1000, completionTokens: 200 });
    expect(cents).toBeNull();
  });

  it("falha na leitura do catálogo devolve null e não lança", async () => {
    aiModelsDeveFalhar = true;
    await expect(
      computeCost({ model: "modelo-que-nao-existe-em-lugar-nenhum", promptTokens: 1000, completionTokens: 200 }),
    ).resolves.toBeNull();
  });
});

describe("computeCost, a tabela do motor antes do nulo (auditoria 09/12/2026, P2)", () => {
  it("modelo fora de ai_pricing e do catálogo, mas na tabela do motor, sai pelo preço do motor", async () => {
    // claude-opus-5.5 no motor: 4 / 20 USD por milhão = 400 / 2.000 centavos por milhão.
    const cents = await computeCost({ model: "anthropic/claude-opus-5.5", promptTokens: 1000, completionTokens: 200 });
    // (1000*400 + 200*2000)/1e6 = 0,8 centavo.
    expect(cents).toBeCloseTo(0.8, 10);
  });

  it("catálogo fora do ar não derruba o preço do motor", async () => {
    aiModelsDeveFalhar = true;
    const cents = await computeCost({ model: "gpt-5.6-luna", promptTokens: 1000, completionTokens: 200 });
    // gpt-5.6-luna no motor: 0,2 / 1,2 USD por milhão → (1000*20 + 200*120)/1e6 = 0,044 centavo.
    expect(cents).toBeCloseTo(0.044, 10);
  });
});
